// The usage collectors in Settings (issue #3076 part 6, design.md "Usage pull, part 6"), an admin's: each collector with
// what it last did, in one line; the draft the form edits (which are on; numbers as text); and the change a save sends — only
// what differs, or why the draft is refused. Pure.
import type { UsagePullSettings, UsagePullSettingsPatch } from './wire.ts';

type Collectors = UsagePullSettings['collectors'];

/** A collector as GET /api/usage/collectors lists it. */
export interface UsageCollectorRow {
  name: string; on: boolean; watermark?: string; lastCollectedAt?: string; lastCalls?: number; lastKept?: number; lastFailedAt?: string; lastError?: string;
}

/** What a collector last did, in one sentence. */
export function collectorLine(c: UsageCollectorRow): string {
  if (c.lastError) return `Its last collect failed: ${c.lastError}.`;
  if (c.lastCollectedAt) return `Last collected ${c.lastCalls ?? 0} calls (${c.lastKept ?? 0} new) at ${c.lastCollectedAt}.`;
  return c.on ? 'Not collected yet.' : 'Off.';
}

export interface UsageCollectorsDraft { on: string[]; intervalSeconds: string; lookbackDays: string }

export const usageCollectorsDraft = (c: Collectors): UsageCollectorsDraft => ({ on: [...c.on], intervalSeconds: String(c.intervalSeconds), lookbackDays: String(c.lookbackDays) });

const whole = (text: string, lo: number, hi: number): number | undefined => {
  const n = Number(text.trim());
  return text.trim() !== '' && Number.isInteger(n) && n >= lo && n <= hi ? n : undefined;
};

/** The change a save sends: only what differs from the saved settings; undefined when nothing does. */
export function usageCollectorsPatch(c: Collectors, d: UsageCollectorsDraft): { ok: true; patch: UsagePullSettingsPatch | undefined } | { ok: false; error: string } {
  const intervalSeconds = whole(d.intervalSeconds, 10, 86_400), lookbackDays = whole(d.lookbackDays, 1, 3650);
  if (intervalSeconds === undefined) return { ok: false, error: 'Interval: a whole number from 10 to 86400' };
  if (lookbackDays === undefined) return { ok: false, error: 'First collect reads back: a whole number of days from 1 to 3650' };
  const p: NonNullable<UsagePullSettingsPatch['collectors']> = {};
  const on = [...new Set(d.on)].sort();
  if (on.join('\n') !== [...c.on].sort().join('\n')) p.on = on;
  if (intervalSeconds !== c.intervalSeconds) p.intervalSeconds = intervalSeconds;
  if (lookbackDays !== c.lookbackDays) p.lookbackDays = lookbackDays;
  return { ok: true, patch: Object.keys(p).length > 0 ? { collectors: p } : undefined };
}
