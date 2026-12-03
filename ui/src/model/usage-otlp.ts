// The usage OTLP export in Settings (issue #3076 part 5, design.md "Usage pull, part 5"), an admin's: what is set, in one
// sentence; the draft the form edits (numbers as text); and the change a save sends — only what differs, or why the draft is
// refused. Pure.
import type { UsagePullSettings, UsagePullSettingsPatch } from './wire.ts';

type Otlp = UsagePullSettings['otlp'];
type Signal = Otlp['signals'][number];
export const OTLP_SIGNAL_CHOICES = ['metrics', 'logs'] as const satisfies readonly Signal[];
export const OTLP_SIGNAL_WORDS: Record<Signal, string> = { metrics: 'the usage stats as metrics', logs: 'the usage events as log records' };

export function usageOtlpSummary(o: Otlp): string {
  if (!o.on) return 'The usage OTLP export is off.';
  const what = o.signals.map((s) => OTLP_SIGNAL_WORDS[s]).join(' and ');
  return `The hopper sends ${what} to ${o.url} every ${o.intervalSeconds} seconds.`;
}

export interface UsageOtlpDraft { on: boolean; url: string; metrics: boolean; logs: boolean; intervalSeconds: string; batchSize: string }

export const usageOtlpDraft = (o: Otlp): UsageOtlpDraft => ({
  on: o.on, url: o.url, metrics: o.signals.includes('metrics'), logs: o.signals.includes('logs'), intervalSeconds: String(o.intervalSeconds), batchSize: String(o.batchSize),
});

const whole = (text: string, lo: number, hi: number): number | undefined => {
  const n = Number(text.trim());
  return text.trim() !== '' && Number.isInteger(n) && n >= lo && n <= hi ? n : undefined;
};

/** The change a save sends: only what differs from the saved export; undefined when nothing does. The daemon checks the URL. */
export function usageOtlpPatch(o: Otlp, d: UsageOtlpDraft): { ok: true; patch: UsagePullSettingsPatch | undefined } | { ok: false; error: string } {
  const intervalSeconds = whole(d.intervalSeconds, 10, 86_400), batchSize = whole(d.batchSize, 1, 10_000);
  if (intervalSeconds === undefined) return { ok: false, error: 'Interval: a whole number from 10 to 86400' };
  if (batchSize === undefined) return { ok: false, error: 'Events a request: a whole number from 1 to 10000' };
  const url = d.url.trim().replace(/\/+$/, ''), signals = OTLP_SIGNAL_CHOICES.filter((s) => d[s]);
  if (d.on && url === '') return { ok: false, error: 'URL: the export on needs an OTLP URL' };
  if (d.on && signals.length === 0) return { ok: false, error: 'Send: the export on needs metrics or logs' };
  const p: NonNullable<UsagePullSettingsPatch['otlp']> = {};
  if (d.on !== o.on) p.on = d.on;
  if (url !== o.url) p.url = url;
  if (signals.join() !== o.signals.join()) p.signals = signals;
  if (intervalSeconds !== o.intervalSeconds) p.intervalSeconds = intervalSeconds;
  if (batchSize !== o.batchSize) p.batchSize = batchSize;
  return { ok: true, patch: Object.keys(p).length > 0 ? { otlp: p } : undefined };
}
