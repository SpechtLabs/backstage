/*
 * OpenTelemetry metrics for the backend, served for Prometheus on :9464/metrics
 * (https://backstage.io/docs/tutorials/setup-opentelemetry).
 *
 * Loaded before the backend with `node --require ./instrumentation.js` (the
 * image's CMD, the Helm chart's command in k8s-deployment, and `yarn start`
 * here), so the global MeterProvider exists before any plugin asks for a
 * meter: @opentelemetry/api hands out no-op meters until one is registered.
 *
 * What it serves: the metrics Backstage itself records through its
 * MetricsService (catalog processing and stitching, entity counts, the
 * scheduler's task runs, scaffolder tasks) plus Node.js runtime metrics
 * (event loop delay, heap, GC). Nothing else: HTTP and database client
 * metrics come from Beyla (eBPF) in the cluster, so there are no
 * auto-instrumentations here, and traces and logs are not exported.
 *
 * Series cost is kept down with views: histograms get a few buckets sized for
 * seconds (the SDK's default buckets are for milliseconds), attributes that
 * multiply series without answering a question are dropped, and the
 * per-step scaffolder histogram is not recorded at all.
 *
 * Plain CommonJS on purpose: it runs before the backend bundle, untranspiled.
 */

// Worker threads inherit --require: only the main thread runs the SDK, or
// every worker would try to listen on the same port.
const { isMainThread } = require('node:worker_threads');

if (isMainThread) {
  // No trace or log pipelines: without these the SDK sets up OTLP exporters
  // to localhost:4318 that nothing listens on. Overridable from the env.
  process.env.OTEL_TRACES_EXPORTER ??= 'none';
  process.env.OTEL_LOGS_EXPORTER ??= 'none';

  const { NodeSDK } = require('@opentelemetry/sdk-node');
  const { PrometheusExporter } = require('@opentelemetry/exporter-prometheus');
  const {
    AggregationType,
    createAllowListAttributesProcessor,
  } = require('@opentelemetry/sdk-metrics');
  const {
    RuntimeNodeInstrumentation,
  } = require('@opentelemetry/instrumentation-runtime-node');

  const port = Number(process.env.OTEL_EXPORTER_PROMETHEUS_PORT ?? 9464);
  // The exporter defaults to localhost, which in the pod is ::1 only: Alloy
  // couldn't reach it. Every interface, unless the env says otherwise.
  const host = process.env.OTEL_EXPORTER_PROMETHEUS_HOST ?? '0.0.0.0';

  const buckets = boundaries => ({
    type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
    options: { boundaries },
  });
  // Catalog processing and stitching: milliseconds to tens of seconds.
  const catalogBuckets = buckets([0.01, 0.05, 0.1, 0.5, 1, 5, 30]);
  // Scheduled tasks: from a quick refresh to a 30 minute timeout.
  const taskBuckets = buckets([0.1, 1, 5, 30, 60, 300, 1800]);

  // Scheduler (every plugin's tasks): one series per task and result.
  // `scope` (global/local) is fixed per task, so it adds nothing. One view
  // per instrument: two views matching one instrument would export it twice.
  const taskAttributes = [
    createAllowListAttributesProcessor(['taskId', 'result']),
  ];
  const views = [
    ...[
      'backend_tasks.task.runs.count',
      'backend_tasks.task.runs.started',
      'backend_tasks.task.runs.completed',
    ].map(instrumentName => ({
      instrumentName,
      attributesProcessors: taskAttributes,
    })),
    {
      instrumentName: 'backend_tasks.task.runs.duration',
      aggregation: taskBuckets,
      attributesProcessors: taskAttributes,
    },
    // Catalog.
    {
      instrumentName: 'catalog.processing.duration',
      aggregation: catalogBuckets,
    },
    {
      instrumentName: 'catalog.processors.duration',
      aggregation: catalogBuckets,
    },
    {
      instrumentName: 'catalog.processing.queue.delay',
      aggregation: catalogBuckets,
    },
    {
      instrumentName: 'catalog.stitching.duration',
      aggregation: catalogBuckets,
    },
    {
      instrumentName: 'catalog.stitching.queue.delay',
      aggregation: catalogBuckets,
    },
    // Scaffolder: per-template task outcomes and durations are enough; one
    // histogram per template step is not worth its series.
    { instrumentName: 'scaffolder.task.duration', aggregation: taskBuckets },
    {
      instrumentName: 'scaffolder.step.duration',
      aggregation: { type: AggregationType.DROP },
    },
    // Runtime: heap used per V8 space is kept; the space sizes (three more
    // series per space) are not. GC pauses are milliseconds.
    {
      instrumentName: 'v8js.memory.heap.space.*',
      aggregation: { type: AggregationType.DROP },
    },
    {
      instrumentName: 'v8js.gc.duration',
      aggregation: buckets([0.001, 0.01, 0.1, 1]),
    },
  ];

  const sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME ?? 'backstage',
    metricReaders: [new PrometheusExporter({ host, port })],
    views,
    instrumentations: [new RuntimeNodeInstrumentation()],
  });
  // Pull-based: nothing to flush on exit, so no shutdown hook (a SIGTERM
  // listener here would also change how the backend's own one behaves).
  sdk.start();
}
