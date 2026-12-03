// The usage pull settings in Settings (issue #3076 part 2, design.md "Usage pull"), an admin's: what is set, in one
// sentence; the draft the form edits (numbers as text); and the change a save sends — only what differs, or why the draft
// is refused. Pure.
import type { UsageMetricsTokenView, UsagePullSettings, UsagePullSettingsPatch } from './wire.ts';

type Range = UsagePullSettings['defaultRange']; type Grain = UsagePullSettings['defaultGrain'];
export const RANGE_CHOICES = ['hour', 'day', 'week', 'month'] as const satisfies readonly Range[];
export const RANGE_WORDS: Record<Range, string> = { hour: 'the last hour', day: 'the last 24 hours', week: 'the last 7 days', month: 'the last 30 days' };
export const GRAIN_CHOICES = ['minute', 'hour', 'day', 'week', 'month'] as const satisfies readonly Grain[];
export const FORMAT_CHOICES = ['json', 'ndjson', 'csv'] as const satisfies readonly UsagePullSettings['defaultFormat'][];

export function usagePullSettingsSummary(s: UsagePullSettings): string {
  const where = s.metrics.loopback && s.metrics.lan ? 'on loopback and across the LAN' : s.metrics.loopback ? 'on loopback only' : s.metrics.lan ? 'across the LAN only' : 'off';
  const token = s.metrics.loopback && s.metrics.tokenOnLoopback ? ' On loopback they need a token too.' : '';
  return `Usage stats read ${RANGE_WORDS[s.defaultRange]} by ${s.defaultGrain}, ${s.pageSize} rows a page. The usage metrics are ${where}${where === 'off' ? '' : ` and sum ${RANGE_WORDS[s.metrics.range]}`}.${token}`;
}

/** The metrics token (part 4), in one sentence: when it was minted and by whom, or that there is none. */
export const metricsTokenLine = (v: UsageMetricsTokenView): string => (v.token
  ? `A metrics token is set. ${v.token.by} minted it at ${v.token.mintedAt.slice(0, 16).replace('T', ' ')} UTC.`
  : 'No metrics token is set.');

export interface UsagePullSettingsDraft {
  defaultRange: Range; defaultGrain: Grain; defaultFormat: UsagePullSettings['defaultFormat'];
  pageSize: string; pageMax: string; maxBuckets: string; followSeconds: string;
  metricsLoopback: boolean; metricsLan: boolean; metricsRange: Range; metricsTokenOnLoopback: boolean;
}

export const usagePullSettingsDraft = (s: UsagePullSettings): UsagePullSettingsDraft => ({
  defaultRange: s.defaultRange, defaultGrain: s.defaultGrain, defaultFormat: s.defaultFormat,
  pageSize: String(s.pageSize), pageMax: String(s.pageMax), maxBuckets: String(s.maxBuckets), followSeconds: String(s.followSeconds),
  metricsLoopback: s.metrics.loopback, metricsLan: s.metrics.lan, metricsRange: s.metrics.range, metricsTokenOnLoopback: s.metrics.tokenOnLoopback,
});

class Refused extends Error {}
const whole = (text: string, lo: number, hi: number, what: string): number => {
  const n = Number(text.trim());
  if (text.trim() === '' || !Number.isInteger(n) || n < lo || n > hi) throw new Refused(`${what}: a whole number from ${lo} to ${hi}`);
  return n;
};

/** The change a save sends: only what differs from the saved settings; undefined when nothing does. */
export function usagePullSettingsPatch(s: UsagePullSettings, d: UsagePullSettingsDraft): { ok: true; patch: UsagePullSettingsPatch | undefined } | { ok: false; error: string } {
  try {
    const to = {
      pageSize: whole(d.pageSize, 1, 100_000, 'Page size'), pageMax: whole(d.pageMax, 1, 100_000, 'Most rows a read may ask for'),
      maxBuckets: whole(d.maxBuckets, 1, 1_000_000, 'Most buckets'), followSeconds: whole(d.followSeconds, 1, 3600, 'Follow interval'),
    };
    if (to.pageSize > to.pageMax) throw new Refused('Page size: not more than the most rows a read may ask for');
    const p: UsagePullSettingsPatch = {};
    if (d.defaultRange !== s.defaultRange) p.defaultRange = d.defaultRange;
    if (d.defaultGrain !== s.defaultGrain) p.defaultGrain = d.defaultGrain;
    if (d.defaultFormat !== s.defaultFormat) p.defaultFormat = d.defaultFormat;
    for (const k of ['pageSize', 'pageMax', 'maxBuckets', 'followSeconds'] as const) if (to[k] !== s[k]) p[k] = to[k];
    const metrics: NonNullable<UsagePullSettingsPatch['metrics']> = {};
    if (d.metricsLoopback !== s.metrics.loopback) metrics.loopback = d.metricsLoopback;
    if (d.metricsLan !== s.metrics.lan) metrics.lan = d.metricsLan;
    if (d.metricsRange !== s.metrics.range) metrics.range = d.metricsRange;
    if (d.metricsTokenOnLoopback !== s.metrics.tokenOnLoopback) metrics.tokenOnLoopback = d.metricsTokenOnLoopback;
    if (Object.keys(metrics).length > 0) p.metrics = metrics;
    return { ok: true, patch: Object.keys(p).length > 0 ? p : undefined };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.message };
    throw e;
  }
}
