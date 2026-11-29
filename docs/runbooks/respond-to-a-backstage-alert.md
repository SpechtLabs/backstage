# Respond to a Backstage alert

Every Backstage alert links here: one section per alert rule (its uid is the
heading) and per SLO (`slo-<id>`). The rules are the alert group `backstage`
in Grafana's Applications folder, defined in
[`grafanaalertrules-backstage.yaml`](https://github.com/SpechtLabs/k8s-deployment/blob/main/apps/grafana-operator/cluster/specht-labs/grafanaalertrules-backstage.yaml);
the SLOs are
[`slos/backstage-*.yaml`](https://github.com/SpechtLabs/k8s-deployment/tree/main/apps/grafana-operator/cluster/specht-labs/slos)
in SpechtLabs/k8s-deployment. [Observability](../observability.md) explains
where each signal comes from.

## Before you start

- **Dashboard**: Grafana → Applications → **Backstage** (uid `backstage`).
  The alert's "View panel" link opens the panel it reads.
- **Cluster access**: the specht-labs kubeconfig. In a checkout of
  k8s-deployment, `mise` sets `KUBECONFIG` for you.
- **Logs**: Loki (spechtlabs), the backend's JSON lines:

  ```logql
  {cluster="specht-labs", namespace="backstage", container="backstage-backend"} | json | level=~"warn|error"
  ```

- **Argo CD** owns everything in the namespace (app `backstage`). Restarts and
  manual Backups are fine; any other change goes through k8s-deployment, or Argo
  CD reverts it.
- `kubectl get cluster` on this cluster means Cluster API's Cluster. Always
  spell out `clusters.postgresql.cnpg.io` for the database.

A first look that answers most alerts:

```bash
kubectl -n backstage get pods -o wide
kubectl -n backstage get clusters.postgresql.cnpg.io backstage-db
kubectl -n backstage logs deploy/backstage --since=30m | grep -E '"level":"(error|warn)"' | tail -20
```

All health rules are warnings and don't page; only the availability and
latency SLOs' fast burns are critical.

## bs-no-ready-pod

**Backstage: no ready pod.** The `backstage` Deployment has had no available
replica for 10 minutes.

**Impact.** The portal and its API are down for everyone, the catalog isn't
refreshed, and cilium-publish and tailscale-publish don't run. A normal deploy
(strategy `Recreate`, one replica) is down for one to three minutes, which is
why the rule waits 10.

**Check.**

```bash
kubectl -n backstage get pods -l app.kubernetes.io/name=backstage
kubectl -n backstage describe pod -l app.kubernetes.io/name=backstage | tail -30
kubectl -n backstage logs deploy/backstage --previous --tail=100
```

- `CrashLoopBackOff`: the previous container's log says why. Usually a config
  error after a change to `app-config.cluster.yaml` (a missing env var, a
  schema error), a failed database migration, or
  `Cannot find module './instrumentation.js'` (the Helm values load
  `instrumentation.js`, but the image is older than the change that added it).
- `Running` but not ready: the startup probe allows 5 minutes
  (`/.backstage/health/v1/liveness`). A cold start runs every plugin's
  migrations and the first catalog pass; check the database is up
  ([bs-db-down](#bs-db-down)).
- `ImagePullBackOff`: the tag in `apps/backstage/base/kustomization.yaml`
  (`images: newTag`) doesn't exist on ghcr.io. Each release's image is pushed
  before its tag; check the SpechtLabs/backstage release.
- `OOMKilled` in `lastState`: see [bs-memory-near-limit](#bs-memory-near-limit).

**Fix.** Revert the change that broke it in k8s-deployment (Argo CD syncs it),
or roll back the image tag. Once the cause is gone:
`kubectl -n backstage rollout restart deployment backstage`.

## bs-db-down

**Backstage: database not ready.** The CloudNativePG Cluster `backstage-db`
(one instance, `backstage-db-1`) had a ready pod in the last day and has none
now, for 5 minutes.

**Impact.** Backstage can't read or write the catalog, search index, scaffolder
tasks or user settings; its pod usually stays up and answers errors, or fails
its startup probe after a restart.

**Check.**

```bash
kubectl -n backstage get clusters.postgresql.cnpg.io backstage-db -o wide
kubectl -n backstage get pods -l cnpg.io/cluster=backstage-db
kubectl -n backstage describe pod backstage-db-1 | tail -30
kubectl -n backstage logs backstage-db-1 -c postgres --tail=100
kubectl -n backstage get pvc backstage-db-1
kubectl -n cnpg-system logs deploy/cnpg-cloudnative-pg --tail=50
```

- Pod `Pending`: the hcloud volume can't attach (node gone, volume stuck on the
  old node). `kubectl -n backstage describe pod backstage-db-1` shows the
  attach error; the hcloud-csi controller logs say more.
- PostgreSQL won't start: the volume is full (`No space left on device`; see
  pf-pvc-filling), or WAL can't be written. Free space by fixing archiving
  ([bs-db-wal-archiving](#bs-db-wal-archiving)) or grow the volume
  (`storage.size` in `apps/backstage/base/postgres-cluster.yaml`).
- The pod is gone and nothing recreates it: the operator is down
  (`kubectl -n cnpg-system get pods`).

**Fix.** Most of the database is a cache of the catalog, which Backstage
rebuilds from git. If the instance can't be repaired, it can be restored from
the base backup plus WAL in `s3://specht-labs-backstage-db` (bootstrap
`recovery` from the `backstage-db-backup` ObjectStore through the
barman-cloud plugin) or, accepting the loss of starred entities, scaffolder
history and settings, recreated empty: delete the Cluster and its PVC and let
Argo CD create it again.

## bs-db-wal-archiving

**Backstage: WAL archiving stalled.** No WAL segment of `backstage-db` has
reached `s3://specht-labs-backstage-db` for over 30 minutes. PostgreSQL
switches segments at least every 5 minutes while Backstage writes (it always
does: the catalog's refresh loop), so this means archiving is failing.

**Impact.** Point-in-time recovery stops at the last archived segment. WAL the
archiver can't ship stays in `pg_wal` and fills the 10 GiB volume; when it's
full, PostgreSQL stops.

**Check.**

```bash
kubectl -n backstage get clusters.postgresql.cnpg.io backstage-db \
  -o jsonpath='{range .status.conditions[*]}{.type}={.status} {.message}{"\n"}{end}'
kubectl -n backstage logs backstage-db-1 -c plugin-barman-cloud --since=1h | tail -30
kubectl -n backstage logs backstage-db-1 -c postgres --since=1h | grep -i archive | tail
```

The `ContinuousArchiving` condition and the sidecar's log name the error:

- `AccessDenied` / `InvalidAccessKeyId`: the keys in Secret `backstage-db-s3`
  (`apps/backstage/cluster/specht-labs/db-s3.secret.yaml`, SOPS) were rotated
  or revoked in Hetzner's console.
- `NoSuchBucket`: bucket `specht-labs-backstage-db` (fsn1) is gone.
- Checksum or header errors: Hetzner's S3 rejects newer AWS SDK checksums;
  `AWS_REQUEST_CHECKSUM_CALCULATION` / `AWS_RESPONSE_CHECKSUM_VALIDATION` must
  stay `when_required` in `postgres-backup.yaml`.
- Connection errors: egress to `fsn1.your-objectstorage.com` is blocked (the
  Cilium policy from the catalog: resource `specht-labs-backstage-db`).
- The barman-cloud plugin itself: `kubectl -n cnpg-system logs deploy/barman-cloud-plugin-barman-cloud`.

**Fix.** Fix the cause; the archiver retries on its own and catches up. Then
take a fresh base backup (see [bs-db-backup-failed](#bs-db-backup-failed)), so
recovery doesn't depend on the gap.

## bs-db-backup-failed

**Backstage: database backup failed.** barman-cloud's last failed base backup
of `backstage-db` is newer than its last successful one. Backups run daily at
03:00 UTC (ScheduledBackup `backstage-db-daily`) and are kept 30 days.

**Impact.** None right away: WAL archiving still protects recent changes. The
newest restorable base backup gets older until one succeeds.

**Check.**

```bash
kubectl -n backstage get backups.postgresql.cnpg.io --sort-by=.metadata.creationTimestamp | tail -5
kubectl -n backstage describe backups.postgresql.cnpg.io <name>
kubectl -n backstage logs backstage-db-1 -c plugin-barman-cloud --since=24h | grep -i backup | tail -30
```

The Backup's `status.error` usually says it (the same S3 causes as in
[bs-db-wal-archiving](#bs-db-wal-archiving)).

**Fix.** Fix the cause, then take a backup now instead of waiting for 03:00:

```bash
kubectl -n backstage create -f - <<EOF
apiVersion: postgresql.cnpg.io/v1
kind: Backup
metadata:
  generateName: backstage-db-manual-
spec:
  cluster:
    name: backstage-db
  method: plugin
  pluginConfiguration:
    name: barman-cloud.cloudnative-pg.io
EOF
```

The alert clears when it completes.

## bs-db-backup-stale

**Backstage: no recent database backup.** The newest base backup in
`s3://specht-labs-backstage-db` is more than 28 hours old: at least one daily
backup didn't run or didn't finish.

**Impact.** As for [bs-db-backup-failed](#bs-db-backup-failed): restores need
a base backup plus all WAL from it on, so an old one makes recovery slower and
riskier.

**Check.**

```bash
kubectl -n backstage get scheduledbackups.postgresql.cnpg.io backstage-db-daily -o yaml | grep -A5 status
kubectl -n backstage get backups.postgresql.cnpg.io --sort-by=.metadata.creationTimestamp | tail -5
```

- No Backup created since: the ScheduledBackup is suspended, gone, or the
  operator is down (`kubectl -n cnpg-system get pods`).
- Backups created but not completed: see
  [bs-db-backup-failed](#bs-db-backup-failed).
- Backups completed but the metric is old: the plugin sidecar reports from the
  ObjectStore; check `kubectl -n backstage get objectstores.barmancloud.cnpg.io backstage-db-backup -o yaml`
  (status) and the sidecar's log.

**Fix.** Take a manual backup as in [bs-db-backup-failed](#bs-db-backup-failed)
and fix whatever stopped the schedule.

## bs-catalog-errors

**Backstage: catalog processing errors.** More than 10% of entity processing
runs have ended in errors or failed for 30 minutes. Normally one or two
entities have errors (well under 1%).

**Impact.** The catalog keeps serving the last good version of every entity,
but changes to the broken ones don't arrive, and new entities from the
affected sources don't appear.

**Check.** The unprocessed entities page in Backstage
(`/catalog-unprocessed-entities`) lists the entities with their errors. In
Loki, the catalog's warnings carry the entity and location:

```logql
{cluster="specht-labs", namespace="backstage", container="backstage-backend"} | json | plugin="catalog" | level="warn" | line_format "{{.entity}} {{.location}} {{.message}}"
```

Many entities with the same error point to a shared cause:

- `401` / `Bad credentials` from GitHub: the GitHub App credentials in Secret
  `backstage-github` (`github.secret.yaml`) or the App's installation.
- `403` / `rate limit`: GitHub's rate limit. The dashboard's _Outgoing HTTP_
  panel shows the backend's GitHub calls by status.
- A YAML or schema error in a file many entities come from (a repo-root
  `catalog-info.yaml` with a Location to many files).
- After a Backstage upgrade: a processor's behaviour changed; compare with the
  release notes.

**Fix.** Fix the source (the catalog-info.yaml, the credentials). Entities are
reprocessed every few minutes; to force one, use _Refresh_ on its page.

## bs-task-failing

**Backstage: scheduled task failing.** A scheduled task failed at least twice,
and in at least half of its runs, over the last 3 hours. The alert names the
task (`taskId`).

**Impact.** Depends on the task:

- `cilium-publish`, `tailscale-publish` (hourly): the policies weren't
  compiled, because reading the catalog failed. No pull requests to
  SpechtLabs/k8s-deployment or SpechtLabs/homelab until it works again. (A
  single policy that fails to publish doesn't fail the task: that is
  [bs-policy-publish-failing](#bs-policy-publish-failing).)
- A catalog provider (GitHub discovery): that source isn't refreshed.
- `search_index_*`: search results get stale.
- Tech Insights fact retrievers: scorecards get stale.

**Check.** Its errors in Loki:

```logql
{cluster="specht-labs", namespace="backstage", container="backstage-backend"} | json | task="<taskId>"
```

The DevTools page in Backstage (`/devtools`, _Scheduled Tasks_) shows each
task's schedule and last run, and can trigger one.

**Fix.** Fix the cause (usually credentials or an upstream API), then trigger
the task from DevTools or wait for its next run. The alert clears once fewer
than half of the runs in 3 hours fail.

## bs-policy-publish-failing

**Backstage: policy publishing failing.** cilium-publish or tailscale-publish
ran but couldn't open or update the pull request for a policy, twice or more
in 3 hours. This rule reads the backend's logs
(`cilium: publishing <ref> failed`, `tailscale: publishing <ref> failed`).

**Impact.** Network policy changes made in the catalog don't reach the repos
they're published to, so the cluster or the tailnet keeps the old policy.
Nothing breaks by itself, but a change someone expects doesn't happen.

**Check.** The error is in the log line:

```logql
{cluster="specht-labs", namespace="backstage", container="backstage-backend"} | json | plugin=~"cilium|tailscale" | level="error"
```

The Cilium and Tailscale pages in Backstage show each policy's last publish
and its error too.

- `Resource not accessible by integration` / `403`: the GitHub App lacks
  contents or pull-request write permission on the target repo, or isn't
  installed there.
- `401` / JWT errors: the App's private key (Secret `backstage-github`) was
  rotated.
- Branch protection or a rule set rejecting the push.

**Fix.** Fix the App's permissions or key, then trigger the task from
DevTools (`/devtools`) or wait for the next hourly run.

## bs-route-missing

**Backstage: gone from the gateway.** Envoy on the tailnet Gateway had a
cluster for `httproute/backstage/backstage/rule/0` in the last day and doesn't
now, for 15 minutes.

**Impact.** `backstage.k8s.specht-labs.de` answers 404 or a TLS error, and
both SLOs go quiet (no requests reach the route).

**Check.**

```bash
kubectl -n backstage get httproute backstage \
  -o jsonpath='{range .status.parents[*].conditions[*]}{.type}={.status} {.reason}: {.message}{"\n"}{end}'
kubectl -n envoy-gateway-system get gateway tailnet -o yaml | grep -B2 -A12 'name: backstage'
kubectl -n envoy-gateway-system get certificate backstage-tls
```

- The HTTPRoute is missing or not `Accepted`: its `parentRefs` (Gateway
  `tailnet`, section `backstage`) no longer match a listener, or it was
  deleted (`apps/backstage/cluster/specht-labs/httproute.yaml`).
- `ResolvedRefs=False`: Service `backstage` port 7007 is missing.
- The listener is invalid: its certificate `backstage-tls` isn't ready (see
  pf-cert-not-renewing).
- Envoy Gateway's controller is down:
  `kubectl -n envoy-gateway-system get pods`.

**Fix.** Restore the route or listener in k8s-deployment and let Argo CD sync.

## bs-metrics-absent

**Backstage: metrics missing.** Alloy scraped the named job in the last day
and hasn't for 15 minutes:

- `backstage`: the backend's OpenTelemetry endpoint, port 9464.
- `backstage/backstage-db`: CloudNativePG's exporter on `backstage-db`, port 9187.

**Impact.** Every Backstage rule on those metrics treats missing data as OK,
so they can't fire meanwhile (the gateway, kube-state-metrics and Loki rules
still work).

**Check.**

```bash
kubectl -n backstage get pods
kubectl -n backstage get servicemonitor backstage
kubectl -n backstage get podmonitor backstage-db
kubectl -n backstage port-forward deploy/backstage 9464 &
curl -s localhost:9464/metrics | head
```

- The pod is down: [bs-no-ready-pod](#bs-no-ready-pod) or
  [bs-db-down](#bs-db-down) fire too.
- Port 9464 answers nothing: the backend runs without `instrumentation.js`
  (the Helm values' `command` lost its `--require ./instrumentation.js`).
- The port answers locally but Alloy can't reach it: a Cilium policy. The
  catalog gives Alloy `specht-labs.de/cilium-metrics-ports` (`tcp:9464` on
  component `backstage`, `tcp:9187` on resource `backstage-db`); check the
  Cilium page in Backstage, and Hubble for drops from the `monitoring`
  namespace.
- Alloy itself: pf-telemetry-absent fires if the whole cluster is missing.

**Fix.** Restore the scrape. If it was removed on purpose, the alert clears a
day later.

## bs-memory-near-limit

**Backstage: memory near limit.** A container (`backstage-backend` or
`postgres`) has used more than 90% of its memory limit for 15 minutes. The
backend normally sits around 30% of its 1536Mi.

**Impact.** At 100% the kernel OOM-kills it: a restart, and for the backend
one to three minutes without Backstage.

**Check.** The dashboard's _Pods_ row: memory against the limit, the V8 heap
(capped at 768Mi by `NODE_OPTIONS`) and GC time.

- Working set high but the heap well below 768Mi: memory outside V8. TechDocs
  builds run mkdocs in the backend container; several at once add up.
- Heap near 768Mi and GC time rising: the backend holds too much (a large
  catalog response, a leak after an upgrade). It will die with
  `JavaScript heap out of memory` rather than be OOM-killed.
- Postgres: `shared_buffers` (64MB) plus per-connection memory; see the
  _Connections by plugin_ panel.

**Fix.** A restart buys time
(`kubectl -n backstage rollout restart deployment backstage`). To keep it,
raise `resources.limits.memory` (and `--max-old-space-size` with it) in
`apps/backstage/base/helm-values.yaml`, or for the database in
`apps/backstage/base/postgres-cluster.yaml`.

## slo-backstageavail

**SLO Backstage — Availability** (`backstageavail`): 99% of requests through
the tailnet gateway answered without a 5xx, over 28 days. Fast burn is
critical, slow burn a warning.

**What counts.** `envoy_cluster_upstream_rq_xx` on route
`httproute/backstage/backstage/rule/0`. A 503 with no pod behind the route
counts too (Envoy's "no healthy upstream"); 4xx don't.

**Check.** The dashboard's _Requests_ row: _Gateway: 5xx by code_ shows which
code, and the _Pod starts_ annotations whether they line up with deploys.

- 503s around deploys: every rollout is a short outage (one replica, strategy
  `Recreate`, because plugins migrate the database on startup). Many deploys
  in a day spend the budget; batch them.
- 503s with no deploy: the pod is down ([bs-no-ready-pod](#bs-no-ready-pod))
  or restarting (pf-pod-restarting).
- 500s: the backend errors. Find the requests in Loki:

  ```logql
  {cluster="specht-labs", namespace="backstage", container="backstage-backend"} | json | type="incomingRequest" | status>=500
  ```

  Often the database ([bs-db-down](#bs-db-down)) or an upstream a plugin
  proxies to (Argo CD, OpenCost, Grafana).

- 504s: a request took longer than the gateway's timeout; see the latency SLO.

**Fix.** Fix the cause above. Budget spent on deploys needs no fix beyond
fewer deploys.

## slo-backstagelatency

**SLO Backstage — Latency** (`backstagelatency`): 98% of requests through the
tailnet gateway get a response within 1s, over 28 days. Fast burn is
critical, slow burn a warning.

**What counts.** `envoy_cluster_upstream_rq_time` on the same route: the time
until the backend starts answering. Normally 99.5% are under 1s; the slow ones
are TechDocs builds and search.

**Check.** The dashboard: _Gateway: upstream latency_, then _In the pod
(Beyla): latency_, _Queries from the backend (Beyla)_ and _Event loop delay_.

- Event loop delay p99 high: the backend is CPU-bound or blocked; every
  request waits. Check _CPU_ and _GC time_ (a heap near its cap).
- Database queries slow: see the _Database_ row (connections, cache hit
  ratio, longest transaction).
- Only some pages slow: TechDocs builds docs on first view after a change
  (mkdocs in the container); slow upstreams behind the proxy plugins.

**Fix.** Depends on the cause: a restart for a wedged process, more memory
for a heap near its cap, fixing a slow upstream.
