# Cilium network policies from the Backstage catalog

A cluster's network policy, rendered from what the catalog already knows:
which Component consumes which API, which Resources an app depends on, where
its pods are. Every pod on the cluster is denied by default; each flow the
catalog says exists is allowed, and the rendered manifests say, rule by rule,
which catalog fact allows it. Backstage shows the policy and keeps a pull
request open with the manifests in the repository Argo CD applies them from.

It is the Tailscale plugin's model (`kind: Tailscale`, catalog grants from
annotations) for traffic inside a cluster.

| Package                                                                                          | What                                                                                              |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| [`@spechtlabs/backstage-plugin-cilium`](../cilium)                                               | Frontend: the `/cilium` page, a Network policy tab on policy entities, flow cards on entity pages |
| `@spechtlabs/backstage-plugin-cilium-backend` (this one)                                         | Renders the policies, serves `/api/cilium`, publishes; `yarn cilium:render` from local checkouts  |
| [`@spechtlabs/backstage-plugin-catalog-backend-module-cilium`](../catalog-backend-module-cilium) | `kind: Cilium`: validation and relations                                                          |
| [`@spechtlabs/backstage-plugin-cilium-common`](../cilium-common)                                 | The entity model, the annotations, the port, selector and peer syntax, the API types              |

## What it renders

One `CiliumClusterwideNetworkPolicy` named `default-deny`, which selects every
pod outside `spec.defaultDeny.exclude` and turns on default deny both ways,
allowing only DNS to kube-dns (through Cilium's DNS proxy, which `toFQDNs`
needs). Then, for every Component and Resource on the cluster, an
`allow-<kind>-<name>` policy selecting its pods, with an ingress rule for each
peer that reaches it and an egress rule for each peer it reaches. These set
`enableDefaultDeny: false`: they only allow, and the default-deny policy alone
decides what is enforced. So a pod in an excluded namespace stays open, while
its flows are still allowed on the other end.

## Modelling a cluster

### The policy

```yaml
apiVersion: specht-labs.de/v1alpha1
kind: Cilium
metadata:
  name: specht-labs
spec:
  type: policy
  owner: group:platform
  cluster: resource:specht-labs # the kubernetes-cluster Resource
  defaultDeny:
    exclude: [kube-system] # namespaces left open
  # How pods reach APIs on the tailnet: the Tailscale operator's egress
  # proxies, narrowed to those of Services in the consumer's namespace.
  tailnetEgress:
    namespace: tailscale
    selector: tailscale.com/parent-resource-type=svc
    consumerNamespaceLabel: tailscale.com/parent-resource-ns
  publish:
    repo: acme/k8s-deployment
    path: apps/cilium-network-policies/cluster/specht-labs/policies.yaml
    flow: pullRequest # or push
```

With `metrics.scraper` the policy names its metrics scraper (a catalog
entity with pods on the cluster, e.g. `component:grafana-k8s-monitoring`): it
reaches every endpoint's `specht-labs.de/cilium-metrics-ports`.

Other fields: `catalogRules` (default true: allow the relations' flows),
`allowWithin` (default true: an endpoint's own pods reach each other), `dns`
(default `kube-system`, `k8s-app=kube-dns`).

### Endpoints

An endpoint is a Component or Resource that `dependsOn` the cluster's
Resource and says where its pods are: `backstage.io/kubernetes-namespace` and
`backstage.io/kubernetes-label-selector`, the annotations the Kubernetes tab
uses. When that selector doesn't cover all of its pods (an operator and the
proxies it runs), `specht-labs.de/cilium-selector` replaces it; `*` is every
pod in the namespace. Pods spread over several namespaces (Cluster API's
providers) list them in `specht-labs.de/cilium-namespaces`.

### Flows from relations

| Relation                                   | Flow                                                                                                                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Component `consumesApi` API                | to the API's providers' pods, if they run on the cluster; else to the API's `cilium-dst` (or its provider's); else, for an API with `specht-labs.de/tailnet-dst`, to the Tailscale egress proxies |
| endpoint `dependsOn` Resource              | to the Resource's pods, or its `cilium-dst` outside the cluster (a bucket, a managed database)                                                                                                    |
| endpoint `dependsOn` Gateway               | the other way: a Resource of `spec.type: gateway` reaches the endpoints that depend on it, the ones it exposes. A Gateway's own dependencies give no flow                                         |
| endpoint `dependsOn` external Component    | to its `cilium-dst` (GitHub, Grafana Cloud)                                                                                                                                                       |
| Component `dependsOn` Component on cluster | none: it says nothing about traffic; `consumesApi` does                                                                                                                                           |

### Annotations

| On                                   | Annotation                            | Says                                                                                                                                                                                                           |
| ------------------------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Component, Resource, API             | `specht-labs.de/cilium-ports`         | the ports it is reached on, in the pod (after Service translation): `tcp:7007, udp:53`. An API's win over its provider's                                                                                       |
| Component, Resource, API             | `specht-labs.de/cilium-allow`         | who else reaches it: `entity:world`, `entity:kube-apiserver`, `entity:remote-node`, `cidr:…`, catalog refs                                                                                                     |
| API, or anything outside the cluster | `specht-labs.de/cilium-dst`           | where it is reached: `fqdn:api.github.com`, `fqdn:*.grafana.net`, `cidr:192.0.2.0/24`, `entity:kube-apiserver`; `none` when it isn't reached over the network (a DNS zone, managed through its provider's API) |
| Component, Resource                  | `specht-labs.de/cilium-selector`      | its pods, when `backstage.io/kubernetes-label-selector` doesn't select them all                                                                                                                                |
| Component, Resource                  | `specht-labs.de/cilium-namespaces`    | its pods' namespaces, when there are several (replaces `backstage.io/kubernetes-namespace`)                                                                                                                    |
| Component, Resource                  | `specht-labs.de/cilium-metrics-ports` | where the policy's metrics scraper reaches its pods: `tcp:9090`                                                                                                                                                |

A flow with no ports is allowed on every port, and the policy warns about the
destination.

### Rules

What isn't one entity using another's (a metrics scraper, a probe, an
operator managing its instances) is a rule entity:

```yaml
apiVersion: specht-labs.de/v1alpha1
kind: Cilium
metadata:
  name: scrape-pods
spec:
  type: rule
  target: cilium:specht-labs
  owner: group:platform
  from: [component:grafana-k8s-monitoring]
  to: ['*'] # every endpoint of the policy
  ports: [tcp:9090]
```

`from` and `to` take catalog refs (a Component's or Resource's pods, an API's
providers' pods), `entity:…`, `cidr:…`, `fqdn:…` (destinations only) and `*`.

### Where the entities may come from

A network policy decides what reaches what: allow `kind: Cilium` from one
location only.

```yaml
catalog:
  locations:
    - type: url
      target: https://github.com/acme/k8s-deployment/blob/main/apps/cilium-network-policies/cluster/specht-labs/policy/*.yaml
      rules:
        - allow: [Cilium]
```

## Publishing

Like the Tailscale plugin: `spec.publish` says where the file goes, and
Backstage writes only to repositories `cilium.allowedRepos` lists, with the
GitHub integration's credentials (task `cilium-publish`, hourly; DevTools can
trigger it).

```yaml
cilium:
  allowedRepos:
    - acme/k8s-deployment
```

## Rendering locally

```sh
yarn cilium:render [--flows] [--out policies.yaml] [--json overview.json] \
  ../k8s-deployment ../homelab ../backstage_resources
```

reads every catalog YAML in the checkouts, rebuilds the relations, prints the
endpoints, their flows (`--flows`) and the policy's problems. Exit status 1
means errors.

## API

|                                                  |                                                                            |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| `GET /api/cilium/overview`                       | every policy: endpoints, flows and why, rules, problems, the rendered file |
| `GET /api/cilium/policies/:namespace/:name/file` | one policy's manifests                                                     |

## Cilium details worth knowing

- The API server calls admission webhooks from its node's `cilium_host`
  address, which Cilium identifies as `remote-node`, not `kube-apiserver`:
  a webhook needs `cilium-allow: entity:kube-apiserver, entity:remote-node`.
- Pods on the host network (node-exporter, Beyla, the cloud controllers) are
  not endpoints: they show up as `host` or `remote-node`.
- Traffic from the local host (kubelet probes) is always allowed.
- `fqdn:*.example.com` matches one label, not `a.b.example.com`.
- Cluster API reaches the cluster it manages through its control-plane load
  balancer, which is `world` to Cilium: a `cidr:` destination.
