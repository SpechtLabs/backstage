/**
 * The annotations that put catalog entities into a cluster's network
 * policy. The relations say who talks to whom; these say what the relations
 * can't: where pods listen, what lies outside the cluster, and who else may
 * reach something.
 *
 *   Component, Resource
 *     backstage.io/kubernetes-namespace       the namespace of its pods
 *     backstage.io/kubernetes-label-selector  which pods are its own
 *     cilium-namespaces  its pods' namespaces, when there are several
 *                        (it replaces the namespace above)
 *     cilium-selector    the pods, when the label selector above (made for
 *                        the Kubernetes tab) doesn't select all of them;
 *                        `*` for every pod in the namespace
 *     cilium-metrics-ports  where the policy's metrics scraper reaches its
 *                        pods (spec.metrics.scraper): `tcp:9090`
 *
 *   Component, Resource, API
 *     cilium-ports       the ports it is reached on, in the pod (after
 *                        Service translation): `tcp:7007, udp:53`. An API's
 *                        ports win over its provider's.
 *     cilium-allow       who else reaches it: Cilium entities
 *                        (`entity:world`, `entity:kube-apiserver`), catalog
 *                        entities (`component:tailscale`), CIDRs
 *
 *   API, Component or Resource outside the cluster
 *     cilium-dst         where it is reached, outside the cluster:
 *                        `fqdn:api.github.com`, `fqdn:*.grafana.net`,
 *                        `cidr:10.0.0.0/8`, `entity:kube-apiserver`; or
 *                        `none`: it isn't reached over the network (a DNS
 *                        zone, reached through its provider's API)
 */
export const ANNOTATION_KUBERNETES_NAMESPACE =
  'backstage.io/kubernetes-namespace';
export const ANNOTATION_KUBERNETES_LABEL_SELECTOR =
  'backstage.io/kubernetes-label-selector';
export const ANNOTATION_CILIUM_SELECTOR = 'specht-labs.de/cilium-selector';
export const ANNOTATION_CILIUM_NAMESPACES = 'specht-labs.de/cilium-namespaces';
export const ANNOTATION_CILIUM_METRICS_PORTS =
  'specht-labs.de/cilium-metrics-ports';
export const ANNOTATION_CILIUM_PORTS = 'specht-labs.de/cilium-ports';
export const ANNOTATION_CILIUM_ALLOW = 'specht-labs.de/cilium-allow';
export const ANNOTATION_CILIUM_DST = 'specht-labs.de/cilium-dst';
/** cilium-dst: not a network destination. */
export const DST_NONE = 'none';

/**
 * The Tailscale plugin's: an API reached across the tailnet, and on which
 * ports (the egress proxy listens on them).
 */
export const ANNOTATION_TAILNET_DST = 'specht-labs.de/tailnet-dst';
export const ANNOTATION_TAILNET_PORTS = 'specht-labs.de/tailnet-ports';

/** Splits a comma-separated annotation value. */
export function annotationList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}
