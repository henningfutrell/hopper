// The usage sinks in Settings → Usage pull (issue #3076 part 3, design.md "Usage pull, part 3"), an admin's: what a sink
// does and its last send, in one line each; the draft the add form edits (numbers and times as text); and the body a save
// sends, or why the draft is refused. Issue #3022 part 12: a financials sink, the scheduled summary, and a monthly sink. Pure.
import type { UsageSink, UsageSinkLast } from './wire.ts';

export const SINK_READS = ['stats', 'pull', 'financials'] as const satisfies readonly UsageSink['read'][];
export const SINK_FORMATS = ['json', 'ndjson', 'csv'] as const satisfies readonly UsageSink['format'][];

const every = (m: number, monthly?: boolean): string => (monthly ? 'on the first of each month at 00:00 UTC' : everyMinutes(m));
const everyMinutes = (m: number): string => (m % 1440 === 0 ? `${m / 1440 === 1 ? 'each day' : `every ${m / 1440} days`} at 00:00 UTC` : m % 60 === 0 ? (m === 60 ? 'each hour' : `every ${m / 60} hours`) : `every ${m} minutes`);

/** What a sink does, in one line. */
export function usageSinkSummary(s: UsageSink): string {
  const what = `${s.read === 'stats' ? 'the usage stats' : s.read === 'pull' ? 'the new usage events' : 'the financials as they stood at each send'}${s.query ? ` (${s.query})` : ''}`;
  const quiet = s.quietHours ? `, not ${s.quietHours.from} to ${s.quietHours.to} ${s.quietHours.timeZone}` : '';
  return `${s.on ? '' : 'Off. '}Sends ${what} as ${s.format.toUpperCase()} to ${s.webhook} ${every(s.everyMinutes, s.monthly)}${quiet}.`;
}

/** A sink's last send, in one line. */
export function usageSinkLastLine(l: UsageSinkLast | undefined): string {
  if (!l) return 'Not sent yet.';
  const when = l.at.slice(0, 16).replace('T', ' ');
  if (!l.ok) return `Failed ${when} UTC: ${l.error ?? 'no answer'}.`;
  return `Sent ${when} UTC: ${l.rows ?? 0} ${l.rows === 1 ? 'row' : 'rows'}${l.status ? `, HTTP ${l.status}` : ''}${l.watermark ? `, watermark ${l.watermark}` : ''}.`;
}

export interface UsageSinkDraft {
  name: string; webhook: string; read: UsageSink['read']; query: string; format: UsageSink['format'];
  everyMinutes: string; monthly: boolean; retries: string; on: boolean; quietFrom: string; quietTo: string; quietZone: string;
}

export const emptySinkDraft = (webhook = ''): UsageSinkDraft => ({
  name: '', webhook, read: 'stats', query: 'range=day&groupBy=model', format: 'csv', everyMinutes: '1440', monthly: false, retries: '3', on: true, quietFrom: '', quietTo: '', quietZone: 'UTC',
});

export const sinkDraftOf = (s: UsageSink): UsageSinkDraft => ({
  name: s.name, webhook: s.webhook, read: s.read, query: s.query, format: s.format, everyMinutes: String(s.everyMinutes), monthly: s.monthly === true, retries: String(s.retries), on: s.on,
  quietFrom: s.quietHours?.from ?? '', quietTo: s.quietHours?.to ?? '', quietZone: s.quietHours?.timeZone ?? 'UTC',
});

const whole = (text: string, lo: number, hi: number, what: string): number | string => {
  const n = Number(text.trim());
  return text.trim() === '' || !Number.isInteger(n) || n < lo || n > hi ? `${what}: a whole number from ${lo} to ${hi}` : n;
};

/** The body a save sends, or why the draft is refused. The daemon checks the query and the webhook. */
export function usageSinkBody(d: UsageSinkDraft): { ok: true; body: UsageSink } | { ok: false; error: string } {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(d.name)) return { ok: false, error: 'Name: lower case letters, digits and -, 1 to 40' };
  if (!d.webhook) return { ok: false, error: 'Webhook: pick a webhook subscription' };
  if (d.read === 'financials' && d.format === 'ndjson') return { ok: false, error: 'Format: a financials sink sends JSON or CSV' };
  const everyMinutes = whole(d.everyMinutes, 5, 10_080, 'Every'), retries = whole(d.retries, 0, 10, 'Tries again');
  if (typeof everyMinutes === 'string') return { ok: false, error: everyMinutes };
  if (typeof retries === 'string') return { ok: false, error: retries };
  const quiet = d.quietFrom.trim() !== '' || d.quietTo.trim() !== '';
  if (quiet && !(/^\d\d:\d\d$/.test(d.quietFrom.trim()) && /^\d\d:\d\d$/.test(d.quietTo.trim()))) return { ok: false, error: 'Quiet hours: from and to as HH:MM, or both empty' };
  return {
    ok: true,
    body: {
      name: d.name, on: d.on, webhook: d.webhook, read: d.read, query: d.query.trim().replace(/^\?/, ''), format: d.format, everyMinutes, ...(d.monthly ? { monthly: true as const } : {}), retries,
      ...(quiet ? { quietHours: { from: d.quietFrom.trim(), to: d.quietTo.trim(), timeZone: d.quietZone.trim() || 'UTC' } } : {}),
    },
  };
}
