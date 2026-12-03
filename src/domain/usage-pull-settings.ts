// The usage pull settings (issue #3076 part 2, design.md "Usage pull"): the knobs of the usage stats, the usage pull and the
// usage metrics, a user's settings record `usagePull`, an admin's to change. The range and grain a stats query that names none
// reads; the format a read that names none answers; the page size and its cap; the most buckets a stats query may hold; how
// often a sync that follows pulls again; and the usage metrics — on or off on loopback and across the LAN, and the range they
// sum. A stored record is read with these defaults, a value not valid read as its default. Pure.
import { USAGE_GRAINS, USAGE_RANGES, type UsageGrain, type UsageRange } from './usage-stats.ts';

export const USAGE_PULL_FORMATS = ['json', 'ndjson', 'csv'] as const;
export type UsagePullFormat = (typeof USAGE_PULL_FORMATS)[number];

/** The bounds of each number. */
export const USAGE_PULL_BOUNDS = { pageSize: [1, 100_000], pageMax: [1, 100_000], followSeconds: [1, 3600], maxBuckets: [1, 1_000_000] } as const;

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
}

export const DEFAULT_USAGE_PULL_SETTINGS: UsagePullSettings = {
  defaultRange: 'week', defaultGrain: 'day', defaultFormat: 'json', pageSize: 1000, pageMax: 10_000, maxBuckets: 50_000, followSeconds: 15,
  metrics: { loopback: true, lan: false, range: 'day', tokenOnLoopback: false },
};

/** A change: any field; in `metrics`, any of its. One left out keeps its value. */
export type UsagePullSettingsPatch = Partial<Omit<UsagePullSettings, 'metrics'>> & { metrics?: Partial<UsagePullSettings['metrics']> };

const oneOf = <T extends string>(all: readonly T[], v: unknown, d: T): T => (all.includes(v as T) ? v as T : d);
const int = (v: unknown, [lo, hi]: readonly [number, number], d: number): number => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? v as number : d);
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);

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
  };
}

/** The settings with a change applied; a field left out keeps its value, also inside `metrics`. */
export function usagePullSettingsPatch(from: UsagePullSettings, p: UsagePullSettingsPatch): UsagePullSettings {
  const defined = <T extends object>(o: T | undefined): Partial<T> => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;
  const { metrics, ...rest } = p;
  return usagePullSettingsOf({ ...from, ...defined(rest), metrics: { ...from.metrics, ...defined(metrics) } });
}
