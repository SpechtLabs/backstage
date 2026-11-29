# Observability

Backstage on specht-labs is watched from Grafana Cloud, over the cluster's own
LGTM stack (Mimir and Loki, tenant `spechtlabs`). Everything below is code in
[SpechtLabs/k8s-deployment](https://github.com/SpechtLabs/k8s-deployment),
applied by the grafana-operator; nothing is edited in the Grafana UI.

## Dashboard

Grafana → Applications → **Backstage** (uid `backstage`,
`components/grafana-dashboards/backstage/backstage.json`). Its rows:
requests at the gateway and in the pod, the catalog, scheduled tasks
(including the cilium-publish and tailscale-publish log lines), the database,
pods and the Node.js runtime, and the backend's warnings and errors from Loki.
For the Grafana plugin's cards on its entity page, component `backstage`
carries `grafana/dashboard-selector: tags @> 'backstage'` and
`grafana/alert-label-selector: service=backstage`.

## SLOs

Both are measured at the tailnet Envoy Gateway, on route
`httproute/backstage/backstage/rule/0`, so they count people's requests and
not kubelet probes:

| SLO                | Objective | SLI                                                                        |
| ------------------ | --------- | -------------------------------------------------------------------------- |
| `backstageavail`   | 99% / 28d | requests answered without a 5xx (a dead backend counts: Envoy answers 503) |
| `backstagelatency` | 98% / 28d | requests with an upstream response within 1s                               |

Definitions: `apps/grafana-operator/cluster/specht-labs/slos/backstage-*.yaml`.
Fast burn pages (critical), slow burn is a warning.

## Alerts

The alert group `backstage` (`grafanaalertrules-backstage.yaml`, folder
Applications) covers what the SLOs can't see, because nobody may be using
the portal at that moment. All are warnings; each links to its section of
[Respond to a Backstage alert](runbooks/respond-to-a-backstage-alert.md).

| Rule                        | Fires when                                                                      |
| --------------------------- | ------------------------------------------------------------------------------- |
| `bs-no-ready-pod`           | no available Backstage pod for 10m                                              |
| `bs-db-down`                | backstage-db has no ready instance for 5m                                       |
| `bs-db-wal-archiving`       | no WAL segment archived to S3 for 30m                                           |
| `bs-db-backup-failed`       | the last base backup failed                                                     |
| `bs-db-backup-stale`        | the newest base backup is over 28h old                                          |
| `bs-catalog-errors`         | over 10% of catalog processing ends in errors for 30m                           |
| `bs-task-failing`           | a scheduled task failed twice, and in half its runs, in 3h                      |
| `bs-policy-publish-failing` | cilium/tailscale-publish failed to publish a policy twice in 3h (from the logs) |
| `bs-route-missing`          | the tailnet gateway lost its route to Backstage                                 |
| `bs-metrics-absent`         | the backend's or the database's metrics stopped arriving                        |
| `bs-memory-near-limit`      | the backend or postgres above 90% of its memory limit for 15m                   |

Restarts, the `backstage-tls` certificate, the database volume and the Argo CD
app are covered cluster-wide by the platform rules (`pf-pod-restarting`,
`pf-cert-not-renewing`, `pf-pvc-filling`, `pf-argocd-app-unhealthy`).

## Where the metrics come from

**The backend's own metrics.** `packages/backend/src/instrumentation.js`
starts the OpenTelemetry Node SDK before the backend
(`node --require ./instrumentation.js`, in the image's CMD, the Helm chart's
`command` and `yarn start`) and serves Prometheus metrics on port **9464**
(`/metrics`). The Service `backstage` exposes it as `http-metrics`, and the
chart's ServiceMonitor has Alloy scrape it every minute (job `backstage`).
It carries what Backstage records through its MetricsService:

- catalog: `catalog_entities_count` (by kind),
  `catalog_processed_entities_count_total` (by result: unchanged, changed,
  errors, failed), `catalog_processing_duration`,
  `catalog_processors_duration`, `catalog_processing_queue_delay`,
  `catalog_stitched_entities_count_total`, `catalog_stitching_duration`,
  `catalog_stitching_queue_length`, `catalog_stitching_queue_delay`,
  `catalog_registered_locations_count`, `catalog_relations_count`
- scheduler, for every plugin's tasks: `backend_tasks_task_runs_count_total`
  (by `taskId`, result started/completed/failed),
  `backend_tasks_task_runs_duration`, `backend_tasks_task_runs_started` /
  `_completed` (timestamps)
- scaffolder: `scaffolder_task_count_total`, `scaffolder_task_duration`,
  `scaffolder_step_count_total`
- Node.js runtime: `nodejs_eventloop_delay_*`, `nodejs_eventloop_utilization`,
  `v8js_memory_heap_used`, `v8js_gc_duration`

Durations are in seconds. Views in `instrumentation.js` keep the series count
down (a few hundred): histograms get a handful of buckets sized for seconds,
the task metrics keep only `taskId` and `result`, and the per-step scaffolder
histogram and V8's per-space size gauges aren't recorded. There are no
auto-instrumentations and no trace or log exporters: Beyla already covers
HTTP and database calls. A new metric from a plugin shows up on its own; give
a new histogram a view with fitting buckets.

**Beyla** (eBPF, grafana-k8s-monitoring) instruments the pod without any code:
`http_server_request_duration_seconds` (every request the backend answers,
probes included), `http_client_request_duration_seconds` (its calls to
GitHub, Tailscale, Argo CD, tsidp) and `db_client_operation_duration_seconds`
(its PostgreSQL queries), all with `k8s_deployment_name="backstage"`.

**Envoy Gateway**: `envoy_cluster_upstream_rq_xx`, `_rq_time` and
`_membership_*` for the route, the SLIs.

**The database.** The PodMonitor `backstage-db`
(`apps/backstage/cluster/specht-labs/postgres-podmonitor.yaml`) scrapes
CloudNativePG's exporter on port **9187** (job `backstage/backstage-db`),
keeping only what the dashboard and rules read: `cnpg_collector_up`,
connections per plugin (`cnpg_backends_total`), `cnpg_pg_stat_archiver_*`,
`cnpg_pg_stat_database_*`, database size, and the barman-cloud plugin's
`barman_cloud_cloudnative_pg_io_*` backup timestamps.

**Kubernetes**: kube-state-metrics and cAdvisor (readiness, restarts, memory
and CPU against limits).

**Logs**: the backend logs JSON to stdout; Alloy ships it to Loki
(spechtlabs) with `namespace="backstage"`, `container="backstage-backend"`.
`| json` gives `level`, `plugin`, `message`, and `task` or `entity` where they
apply.

With the catalog's default-deny Cilium policy, Alloy reaches only the ports in
`specht-labs.de/cilium-metrics-ports`: `tcp:9464` on component `backstage`,
`tcp:9187` on resource `backstage-db`.

## Locally

`yarn start` loads `instrumentation.js` too, so a local backend serves its
metrics on <http://localhost:9464/metrics>. Set
`OTEL_EXPORTER_PROMETHEUS_PORT` to move it.
