// The usage pull settings (issue #3076 part 2, design.md "Usage pull"): the knobs of the usage stats, the usage pull and the
// usage metrics, a user's settings record `usagePull`, an admin's to change. The range and grain a stats query that names none
// reads; the format a read that names none answers; the page size and its cap; the most buckets a stats query may hold; how
// often a sync that follows pulls again; and the usage metrics — on or off on loopback and across the LAN, and the range they
// sum; and the usage OTLP export (part 5): on or off, its OTLP base URL, the signals, how often and how many events a request;
// and the usage collectors (part 6): which are on, how often each collects, and how far back a first collect reads.
// A stored record is read with these defaults, a value not valid read as its default. Pure.
import { telemetryEndpointProblem } from './telemetry-settings.ts';
import { USAGE_GRAINS, USAGE_RANGES, type UsageGrain, type UsageRange } from './usage-stats.ts';

export const USAGE_PULL_FORMATS = ['json', 'ndjson', 'csv'] as const;
export type UsagePullFormat = (typeof USAGE_PULL_FORMATS)[number];

/** The signals of the usage OTLP export (part 5): the usage stats as OTLP metrics, the usage events as OTLP log records. */
export const USAGE_OTLP_SIGNALS = ['metrics', 'logs'] as const;
export type UsageOtlpSignal = (typeof USAGE_OTLP_SIGNALS)[number];

/** The bounds of each number. */
export const USAGE_PULL_BOUNDS = {
  pageSize: [1, 100_000], pageMax: [1, 100_000], followSeconds: [1, 3600], maxBuckets: [1, 1_000_000], otlpIntervalSeconds: [10, 86_400], otlpBatchSize: [1, 10_000],
  collectorIntervalSeconds: [10, 86_400], collectorLookbackDays: [1, 3650],
} as const;

/** A usage collector's name as the settings keep it: a usage source instance's name. */
export const COLLECTOR_NAME = /^[\w.:@-]{1,100}$/;

/**
 * The usage collectors (part 6): the usage source instances, by name, whose `collect` the hopper calls — none by default —,
 * every `intervalSeconds` each, and how many days back the first collect of each reads (`lookbackDays`).
 */
export interface UsageCollectorSettings { on: string[]; intervalSeconds: number; lookbackDays: number }

/**
 * The usage OTLP export (part 5): while `on`, every `intervalSeconds` the usage stats go to `<url>/v1/metrics` and the usage
 * events kept since the last export to `<url>/v1/logs`, at most `batchSize` events a request; OTLP over HTTP and JSON. Only
 * the signals named. `url`: the OTLP base URL, no user, password, query or fragment; empty, none yet.
 */
export interface UsageOtlpSettings { on: boolean; url: string; signals: UsageOtlpSignal[]; intervalSeconds: number; batchSize: number }

export interface UsagePullSettings {
  defaultRange: UsageRange; defaultGrain: UsageGrain; defaultFormat: UsagePullFormat;
  /** The page a read gets when it names no `limit`; never more than `pageMax`. */
  pageSize: number;
  /** The most a read may ask for. */
  pageMax: number;
  /** A stats query of more buckets is refused. */
  maxBuckets: number;
  /** How often `hopper usage pull --follow` pulls again when it names no `--interval`. */
  followSeconds: number;
  /**
   * The usage metrics (`GET /api/usage/metrics`): served on loopback, across the LAN (with a session, an API token or the
   * metrics token), and the range they sum. `tokenOnLoopback` (part 4): on loopback too, only with one of those.
   */
  metrics: { loopback: boolean; lan: boolean; range: UsageRange; tokenOnLoopback: boolean };
  /** The usage OTLP export (part 5); off by default. */
  otlp: UsageOtlpSettings;
  /** The usage collectors (part 6); none on by default. */
  collectors: UsageCollectorSettings;
}

export const DEFAULT_USAGE_PULL_SETTINGS: UsagePullSettings = {
  defaultRange: 'week', defaultGrain: 'day', defaultFormat: 'json', pageSize: 1000, pageMax: 10_000, maxBuckets: 50_000, followSeconds: 15,
  metrics: { loopback: true, lan: false, range: 'day', tokenOnLoopback: false },
  otlp: { on: false, url: '', signals: [...USAGE_OTLP_SIGNALS], intervalSeconds: 60, batchSize: 1000 },
  collectors: { on: [], intervalSeconds: 300, lookbackDays: 30 },
};

/** A change: any field; in `metrics`, `otlp` and `collectors`, any of theirs. One left out keeps its value. */
export type UsagePullSettingsPatch = Partial<Omit<UsagePullSettings, 'metrics' | 'otlp' | 'collectors'>> & {
  metrics?: Partial<UsagePullSettings['metrics']>; otlp?: Partial<UsageOtlpSettings>; collectors?: Partial<UsageCollectorSettings>;
};

/** The OTLP base URL as kept: trimmed, with no trailing slash. */
export const usageOtlpUrl = (url: string): string => url.trim().replace(/\/+$/, '');

/** Why the usage OTLP export cannot be kept; undefined: it can. The URL as kept (`usageOtlpUrl`). */
export function usageOtlpProblem(s: UsageOtlpSettings): string | undefined {
  if (s.url !== '' && telemetryEndpointProblem(s.url)) return 'the OTLP URL is an http or https base URL with a host, and no user, password, query or fragment, for example http://collector:4318';
  if (!s.on) return undefined;
  if (s.url === '') return 'the usage OTLP export on needs a URL';
  if (s.signals.length === 0) return 'the usage OTLP export on needs a signal: metrics or logs';
  return undefined;
}

const oneOf = <T extends string>(all: readonly T[], v: unknown, d: T): T => (all.includes(v as T) ? v as T : d);
const int = (v: unknown, [lo, hi]: readonly [number, number], d: number): number => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? v as number : d);
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);

/** The stored export: a URL not valid reads as none; on with no URL or no signal reads as off. */
function otlpOf(s: Partial<UsageOtlpSettings> | undefined): UsageOtlpSettings {
  const d = DEFAULT_USAGE_PULL_SETTINGS.otlp, B = USAGE_PULL_BOUNDS;
  const kept = typeof s?.url === 'string' ? usageOtlpUrl(s.url) : d.url;
  const url = kept !== '' && telemetryEndpointProblem(kept) ? '' : kept;
  const signals = Array.isArray(s?.signals) ? USAGE_OTLP_SIGNALS.filter((x) => s.signals!.includes(x)) : d.signals;
  const o = { on: bool(s?.on, d.on), url, signals, intervalSeconds: int(s?.intervalSeconds, B.otlpIntervalSeconds, d.intervalSeconds), batchSize: int(s?.batchSize, B.otlpBatchSize, d.batchSize) };
  return usageOtlpProblem(o) === undefined ? o : { ...o, on: false };
}

/** The stored collectors: a name that is no instance name is dropped, each name once. */
function collectorsOf(s: Partial<UsageCollectorSettings> | undefined): UsageCollectorSettings {
  const d = DEFAULT_USAGE_PULL_SETTINGS.collectors, B = USAGE_PULL_BOUNDS;
  const on = Array.isArray(s?.on) ? [...new Set(s.on.filter((n): n is string => typeof n === 'string' && COLLECTOR_NAME.test(n)))] : d.on;
  return { on, intervalSeconds: int(s?.intervalSeconds, B.collectorIntervalSeconds, d.intervalSeconds), lookbackDays: int(s?.lookbackDays, B.collectorLookbackDays, d.lookbackDays) };
}

/** A stored record with its defaults: each value not valid reads as its default; a page size above the cap reads as the cap. */
export function usagePullSettingsOf(stored: UsagePullSettingsPatch | undefined): UsagePullSettings {
  const d = DEFAULT_USAGE_PULL_SETTINGS, s = stored ?? {}, B = USAGE_PULL_BOUNDS;
  const pageMax = int(s.pageMax, B.pageMax, d.pageMax);
  return {
    defaultRange: oneOf(USAGE_RANGES, s.defaultRange, d.defaultRange), defaultGrain: oneOf(USAGE_GRAINS, s.defaultGrain, d.defaultGrain),
    defaultFormat: oneOf(USAGE_PULL_FORMATS, s.defaultFormat, d.defaultFormat),
    pageSize: Math.min(int(s.pageSize, B.pageSize, d.pageSize), pageMax), pageMax,
    maxBuckets: int(s.maxBuckets, B.maxBuckets, d.maxBuckets), followSeconds: int(s.followSeconds, B.followSeconds, d.followSeconds),
    metrics: { loopback: bool(s.metrics?.loopback, d.metrics.loopback), lan: bool(s.metrics?.lan, d.metrics.lan), range: oneOf(USAGE_RANGES, s.metrics?.range, d.metrics.range), tokenOnLoopback: bool(s.metrics?.tokenOnLoopback, d.metrics.tokenOnLoopback) },
    otlp: otlpOf(s.otlp), collectors: collectorsOf(s.collectors),
  };
}

/** The settings with a change applied; a field left out keeps its value, also inside `metrics`, `otlp` and `collectors`. */
export function usagePullSettingsPatch(from: UsagePullSettings, p: UsagePullSettingsPatch): UsagePullSettings {
  const defined = <T extends object>(o: T | undefined): Partial<T> => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;
  const { metrics, otlp, collectors, ...rest } = p;
  return usagePullSettingsOf({
    ...from, ...defined(rest), metrics: { ...from.metrics, ...defined(metrics) }, otlp: { ...from.otlp, ...defined(otlp) }, collectors: { ...from.collectors, ...defined(collectors) },
  });
}
