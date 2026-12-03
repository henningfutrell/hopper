// The usage OTLP export's payloads (issue #3076 part 5, design.md "Usage pull, part 5"): the usage stats as OTLP metrics and
// the usage events as OTLP log records, each the body of one OTLP/HTTP JSON request. Built with the OpenTelemetry SDK and its
// JSON serializer, not by hand: a meter provider of its own for each export, whose gauges observe the rows given and are
// collected once, and a logger provider of its own whose records are kept and serialized. Neither is the process's global
// provider, so the hopper's own telemetry (design.md "Telemetry") never carries the usage numbers, and no exporter reads the
// launch's OTEL_* variables: the launch's collector headers never go to the usage OTLP URL. The metric names and their labels
// are those of the usage metrics (`GET /api/usage/metrics`); a log record's attributes are the columns of the usage pull.
// Counts and identifiers only: never the text of a prompt or an answer.
import type { Attributes } from '@opentelemetry/api';
import { JsonLogsSerializer, JsonMetricsSerializer } from '@opentelemetry/otlp-transformer';
import { resourceFromAttributes, type Resource } from '@opentelemetry/resources';
import { LoggerProvider, type LogRecordProcessor, type SdkLogRecord } from '@opentelemetry/sdk-logs';
import { MeterProvider, MetricReader } from '@opentelemetry/sdk-metrics';
import { USAGE_METRIC_FAMILIES, USAGE_METRIC_LABELS } from '../domain/usage-metrics.ts';
import { PULL_COLUMNS, type PulledEvent, type UsageStat } from '../domain/usage-stats.ts';

/** The instrumentation scope of both signals. */
export const USAGE_OTLP_SCOPE = 'hopper.usage';
/** The event name of each usage event's log record. */
export const USAGE_OTLP_EVENT_NAME = 'hopper.usage_event';

/** The resource: `service.name` hopper only; no host, user or command line. */
export const usageOtlpResource = (): Resource => resourceFromAttributes({ 'service.name': 'hopper' });

/** A reader that collects only when asked. */
class OnceReader extends MetricReader {
  protected async onShutdown(): Promise<void> {}
  protected async onForceFlush(): Promise<void> {}
}

/**
 * The stats rows of one bucket, grouped by the usage metrics' labels, as an OTLP metrics request: one gauge per family, one
 * data point per group (and per `kind` or `quantile`), and `hopper_usage_window_seconds`, the range they sum.
 */
export async function usageOtlpMetrics(rows: readonly UsageStat[], windowSeconds: number, resource: Resource): Promise<string> {
  const reader = new OnceReader();
  const provider = new MeterProvider({ resource, readers: [reader] });
  const meter = provider.getMeter(USAGE_OTLP_SCOPE);
  const window = meter.createObservableGauge('hopper_usage_window_seconds', { description: 'The range the usage metrics sum, up to the export.', unit: 's' });
  const gauges = USAGE_METRIC_FAMILIES.map((f) => ({ f, gauge: meter.createObservableGauge(f.name, { description: f.help }) }));
  meter.addBatchObservableCallback((r) => {
    r.observe(window, windowSeconds);
    for (const { f, gauge } of gauges) {
      for (const row of rows) {
        const group = Object.fromEntries(USAGE_METRIC_LABELS.map((d) => [d, row.group[d] ?? '']));
        for (const [extra, v] of f.values(row)) if (v !== undefined && Number.isFinite(v)) r.observe(gauge, v, { ...group, ...extra });
      }
    }
  }, [window, ...gauges.map((g) => g.gauge)]);
  try {
    const { resourceMetrics, errors } = await reader.collect();
    if (errors.length > 0) throw errors[0] instanceof Error ? errors[0] : new Error(String(errors[0]));
    return new TextDecoder().decode(JsonMetricsSerializer.serializeRequest(resourceMetrics));
  } finally {
    await provider.shutdown();
  }
}

/** A usage event's attributes: each column of the usage pull it has a value for. */
export function usageEventAttributes(e: PulledEvent): Attributes {
  const row = e as unknown as Record<string, unknown>, out: Attributes = {};
  for (const c of PULL_COLUMNS) {
    const v = row[c];
    if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) out[c] = v;
  }
  return out;
}

/** The usage events as an OTLP logs request: one log record each, at the time of its call, with no body. */
export async function usageOtlpLogs(events: readonly PulledEvent[], resource: Resource): Promise<string> {
  const kept: SdkLogRecord[] = [];
  const keep: LogRecordProcessor = { onEmit: (r) => { kept.push(r); }, forceFlush: async () => {}, shutdown: async () => {} };
  const provider = new LoggerProvider({ resource, processors: [keep] });
  const logger = provider.getLogger(USAGE_OTLP_SCOPE);
  for (const e of events) logger.emit({ timestamp: new Date(e.at ?? e.readAt), observedTimestamp: new Date(e.readAt), eventName: USAGE_OTLP_EVENT_NAME, attributes: usageEventAttributes(e) });
  try {
    return new TextDecoder().decode(JsonLogsSerializer.serializeRequest(kept));
  } finally {
    await provider.shutdown();
  }
}
