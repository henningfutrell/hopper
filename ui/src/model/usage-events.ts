// The usage events' words (issue #3019, part 3): how a job's harness is metered, the model it asked for next to the models it
// ran, and one row per model call, as the job view shows them (GET /api/jobs/:id/usage); and the usage event settings' draft
// in Settings (POST /ui/api/usage/event-settings), with the usage receiver (part 4) and the model proxy (issue #3108). Pure.
import { tokenCount } from './token-ledger.ts';
import type { Harness, Metering, ProxyHarness, ReceiverHarness, UsageEvent, UsageEventSettings } from './wire.ts';

/** GET /api/jobs/:id/usage. */
export interface JobUsage { events: UsageEvent[]; metering: Metering; routing: { requested?: string; served: string[]; differs: boolean } }

/** The built-in harnesses, in the daemon's order, with the name a person reads. */
export const HARNESS_NAMES: Readonly<Record<string, string>> = { 'claude-code': 'Claude Code', codex: 'Codex', 'cursor-agent': 'Cursor Agent', opencode: 'opencode', omp: 'omp' };
export const HARNESS_LIST: Harness[] = Object.keys(HARNESS_NAMES);
/** The name a person reads: a custom executor plugin's harness (part 7) by its own name. */
export const harnessName = (h: Harness): string => HARNESS_NAMES[h] ?? h;
/** The harnesses the usage receiver reads (part 4). */
export const RECEIVER_LIST: ReceiverHarness[] = ['claude-code', 'codex'];
/** The harnesses the model proxy can carry (issue #3108). */
export const PROXY_LIST: ProxyHarness[] = ['opencode'];

const SOURCE_NAMES = { log: 'session log', print: 'print-mode answer', otel: 'OpenTelemetry export', proxy: 'calls through the model proxy', collector: 'usage collector' } as const;

/** How the job's use is read, or why it is not: an unmetered job's use is not known, never zero. */
export const meteringLine = (m: Metering): string => (m.metered
  ? `Read from ${harnessName(m.harness)}'s ${m.sources.map((s) => SOURCE_NAMES[s]).join(' and ')}.`
  : `Unmetered: ${m.why}. Its use is not known; it is not zero.`);

/** The model asked for next to the models that ran; undefined: no call read yet. */
export function routingLine(r: JobUsage['routing']): { text: string; differs: boolean } | undefined {
  if (r.served.length === 0) return undefined;
  const text = `Asked for ${r.requested ?? 'the harness\'s default'} · ran ${r.served.join(', ')}`;
  return { text: r.differs ? `${text} · a model ran that was not asked for: a fallback, an escalation or the harness's default` : text, differs: r.differs };
}

/** One model call's cells: its time (UTC), model, tokens, estimated cost, duration and tool calls. */
export function eventCells(e: UsageEvent): { at: string; model: string; tokens: string; cost: string; took: string; tools: string } {
  const tokens = [`${tokenCount(e.input)} in`, `${tokenCount(e.output)} out`, `${tokenCount(e.cacheRead)} cache read`, `${tokenCount(e.cacheWrite)} cache write`,
    ...(e.reasoning ? [`${tokenCount(e.reasoning)} reasoning`] : [])].join(' · ');
  return {
    at: (e.at ?? e.readAt).slice(11, 19), model: e.model, tokens,
    cost: e.costUsd === undefined ? 'no price' : `$${e.costUsd.toFixed(4)}`,
    took: e.durationMs === undefined ? '' : `${(e.durationMs / 1000).toFixed(1)} s`, tools: e.toolCalls ? String(e.toolCalls) : '',
  };
}

/** `receiver` (part 4): the harnesses whose jobs export to the usage receiver; `proxy` (issue #3108): through the model proxy. */
export interface UsageEventSettingsDraft { off: Harness[]; retentionDays: string; receiver: ReceiverHarness[]; proxy: ProxyHarness[] }

/**
 * The change a save sends: only what differs (undefined: nothing to save), or why the draft is refused. `harnesses`: the ones
 * Settings lists (GET /api/usage/event-settings, part 7: the built-ins' and each executor plugin's).
 */
export function usageEventSettingsPatch(s: UsageEventSettings, d: UsageEventSettingsDraft, harnesses: readonly Harness[] = HARNESS_LIST): { ok: true; patch: Partial<UsageEventSettings> | undefined } | { ok: false; error: string } {
  const days = Number(d.retentionDays.trim() || 'x');
  if (!Number.isInteger(days) || days < 1 || days > 3650) return { ok: false, error: 'Retention: a whole number of days from 1 to 3650' };
  const off = harnesses.filter((h) => d.off.includes(h)), receiver = RECEIVER_LIST.filter((h) => d.receiver.includes(h)), proxy = PROXY_LIST.filter((h) => d.proxy.includes(h));
  const patch: Partial<UsageEventSettings> = {
    ...(off.join() !== harnesses.filter((h) => s.off.includes(h)).join() ? { off } : {}), ...(days !== s.retentionDays ? { retentionDays: days } : {}),
    ...(receiver.join() !== RECEIVER_LIST.filter((h) => s.receiver.includes(h)).join() ? { receiver } : {}),
    ...(proxy.join() !== PROXY_LIST.filter((h) => s.proxy.includes(h)).join() ? { proxy } : {}),
  };
  return { ok: true, patch: Object.keys(patch).length > 0 ? patch : undefined };
}
