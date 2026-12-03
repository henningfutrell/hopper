// Usage events (issue #3019, design.md "Usage events"): one record per model call of a job's harness — the local, signed-in
// agent CLI that ran it —, taken from what the harness already writes (its session log, its print-mode answer), never from
// a call the hopper makes to a model. Counts and metadata only: an event holds no text of a prompt or an answer, and every
// name in it is an identifier, checked here. The token ledger's rows (`job_token_use`) stay the rollup: a job's events sum to
// them. Pure.
import { PRICE_MULTIPLIERS, SHIPPED_PRICING, type Pricing } from './price-book.ts';
import type { TokenCounts } from './token-usage.ts';
import type { UsagePriceSums, UsagePullQuery, UsageStatsQuery, UsageStatsSums } from './usage-stats.ts';
import type { ReasoningBaseline, SizeBaseline } from './usage-alert-prompt.ts';
import type { MinuteBaseline } from './usage-alert-spike.ts';

/**
 * The harnesses the built-in executor plugins run, in the order a person reads them. A custom executor plugin names its own
 * harness (part 7): a harness is any harness name (`isHarness`); these are only the ones the hopper ships.
 */
export const HARNESSES = ['claude-code', 'codex', 'cursor-agent', 'opencode', 'omp'] as const;
/** A harness name: lowercase letters, digits and dashes, at most 64 (`HARNESS_NAME`). */
export type Harness = string;
export const HARNESS_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const isHarness = (v: unknown): v is Harness => typeof v === 'string' && HARNESS_NAME.test(v);

/**
 * Where an event was read: the harness's session log, its print-mode answer, its OpenTelemetry export to the usage receiver
 * (part 4), the model proxy's read of the provider's answer (issue #3108), or a usage collector (issue #3076 part 6).
 */
export const USAGE_SOURCES = ['log', 'print', 'otel', 'proxy', 'collector'] as const;
export type UsageSource = (typeof USAGE_SOURCES)[number];

/**
 * One model call, as its harness's adapter read it. `id`: stable — the harness's own request id where it gives one —, so an
 * event read again is kept once. `model`: the model that served it; `requestedModel`: the one the job asked for. Tool calls:
 * the tool uses the call asked for. `provider`: the call's own, when its harness names one per call. `reasoning`: the part of
 * `output` that was reasoning. `speed`: the call's own, when its harness reports it (Claude's `usage.speed`).
 * `serviceTier`: the provider's service tier that served it (`standard`, `priority`, `batch`), where the harness reports it
 * (issue #3020 part 6). `toolHash`: the call's tool hash (issue #3023 part 20, `toolHashOf`), 16 hex characters, when it
 * used a tool and its harness's adapter read its tool uses. `promptHash`: the hash of the prompt the call was the first to
 * answer (issue #3023 part 23, `promptHashOf`), 16 hex characters, when its harness's adapter read its prompts. `costUsd`:
 * the list-price equivalent by the user's price book (`callCostUsd`), unrounded; absent when the model has no price.
 */
export interface UsageCall extends TokenCounts {
  id: string; at?: string; model: string; provider?: string; turn?: string; reasoning?: number; speed?: string; durationMs?: number; status?: 'ok' | 'error'; retries?: number; toolCalls?: number; serviceTier?: string; toolHash?: string; promptHash?: string;
}

/** A usage event as kept: the call, its job and session, the harness and adapter that read it, and where it ran. */
export interface UsageEvent extends UsageCall {
  jobId: string; session: string; harness: Harness; source: UsageSource; provider?: string; requestedModel?: string; effort?: string; speed?: string;
  machineId?: string; account?: string; costUsd?: number; readAt: string;
}

/** How a job's harness is metered: by which adapters, or none. */
export type Metering = { metered: true; harness: Harness; sources: UsageSource[] } | { metered: false; why: string };

/**
 * A harness adapter (part 7): what an executor plugin declares of the harness it runs (`PluginDefinition.harness`) — its
 * harness name, and where the adapter reads its model calls: the harness's session log (`log`) or each turn's answer
 * (`print`), reported through `ExecutionContext.tokenUse`. The usage receiver (`otel`) is the hopper's own, never a
 * plugin's to declare. An executor whose plugin declares none is unmetered: its jobs show "unmetered", never zero.
 */
export interface HarnessAdapter { harness: Harness; sources: ('log' | 'print')[] }
const ADAPTER_SOURCES: readonly string[] = ['log', 'print'];

/** Why `x` is not a harness adapter, or undefined when it is one. Checked when a plugin is loaded. */
export function harnessAdapterProblem(x: unknown): string | undefined {
  if (typeof x !== 'object' || x === null) return 'harness must be an object { harness, sources }';
  const a = x as Record<string, unknown>;
  if (!isHarness(a.harness)) return `harness.harness must match ${HARNESS_NAME} (got ${JSON.stringify(a.harness)})`;
  if (!Array.isArray(a.sources) || a.sources.length === 0 || a.sources.some((s) => !ADAPTER_SOURCES.includes(s as string))) {
    return `harness.sources must name one or more of ${ADAPTER_SOURCES.join(', ')} (got ${JSON.stringify(a.sources)})`;
  }
  return undefined;
}

/**
 * The usage receiver (part 4): the harnesses whose OpenTelemetry export the receiver reads, by the executor plugins whose
 * jobs it points at it. Claude Code's interactive executor (its print mode keeps its answer, whose ids are per turn, so no
 * call counts twice), and codex (part 5), whose print answer's events for a turn the receiver kept are passed over.
 */
export const RECEIVER_HARNESSES = ['claude-code', 'codex'] as const;
export type ReceiverHarness = (typeof RECEIVER_HARNESSES)[number];
export const RECEIVER_EXECUTORS: Readonly<Record<string, ReceiverHarness>> = { 'herdr-claude': 'claude-code', codex: 'codex' };

/**
 * The model proxy (issue #3108, design.md "Usage events"): the harnesses whose model calls go through the hopper's
 * pass-through proxy when an admin turns it on, by the executor plugins whose jobs it points at it. Only opencode: its
 * events name no model. cursor-agent talks to Cursor's own service, not to a provider, so no proxy reads it.
 */
export const PROXY_HARNESSES = ['opencode'] as const;
export type ProxyHarness = (typeof PROXY_HARNESSES)[number];
export const PROXY_EXECUTORS: Readonly<Record<string, ProxyHarness>> = { opencode: 'opencode' };

/**
 * The usage event settings (part 3), an admin's: the harnesses whose events are not kept (`off`; the token ledger still counts
 * their jobs), how many days an event is kept (`retentionDays`), and the harnesses whose jobs export to the usage receiver
 * (`receiver`, part 4; none by default), and the harnesses whose jobs call their models through the model proxy (`proxy`,
 * issue #3108; none by default). Read at each keep and each job start, so a change applies without a restart.
 */
export interface UsageEventSettings { off: Harness[]; retentionDays: number; receiver: ReceiverHarness[]; proxy: ProxyHarness[] }
export const DEFAULT_USAGE_EVENT_SETTINGS: UsageEventSettings = { off: [], retentionDays: 90, receiver: [], proxy: [] };
export const MAX_USAGE_EVENT_RETENTION_DAYS = 3650;

const known = <T extends string>(list: readonly T[], v: readonly string[] | undefined): T[] => (v ?? []).filter((h): h is T => (list as readonly string[]).includes(h));

/** The settings as kept, over the defaults; a value that is no harness name, or a harness the receiver does not read, is dropped. */
export function usageEventSettingsOf(s: Partial<UsageEventSettings> | undefined): UsageEventSettings {
  return { off: (s?.off ?? []).filter(isHarness), retentionDays: s?.retentionDays ?? DEFAULT_USAGE_EVENT_SETTINGS.retentionDays, receiver: known(RECEIVER_HARNESSES, s?.receiver),
    proxy: known(PROXY_HARNESSES, s?.proxy) };
}

/** Whether the receiver reads the jobs of an executor plugin now. */
export const receives = (plugin: string, s: UsageEventSettings): boolean => { const h = RECEIVER_EXECUTORS[plugin]; return h !== undefined && s.receiver.includes(h); };
/** Whether the model proxy reads the jobs of an executor plugin now. */
export const proxies = (plugin: string, s: UsageEventSettings): boolean => { const h = PROXY_EXECUTORS[plugin]; return h !== undefined && s.proxy.includes(h); };

/** The time before which an event is past the retention. */
export const retentionCut = (s: UsageEventSettings, now: Date): string => new Date(now.getTime() - s.retentionDays * 86_400_000).toISOString();

/**
 * How the jobs of an executor plugin are metered, by the harness adapter it declares (`adapter`, part 7); `plugin`
 * undefined: the executor is not configured now.
 */
export function meteringOf(plugin: string | undefined, adapter: HarnessAdapter | undefined, settings?: UsageEventSettings): Metering {
  if (plugin === undefined) return { metered: false, why: 'its executor is not configured now' };
  const a = adapter;
  if (a && settings?.off.includes(a.harness)) return { metered: false, why: `usage events are off for the ${a.harness} harness in Settings` };
  if (!a) return { metered: false, why: `no harness adapter reads the ${plugin} executor yet` };
  return { metered: true, harness: a.harness, sources: [...a.sources, ...(settings && receives(plugin, settings) ? ['otel' as const] : []), ...(settings && proxies(plugin, settings) ? ['proxy' as const] : [])] };
}

/** The provider of a harness's models, when the harness has one. */
export const PROVIDER: Readonly<Record<string, string>> ={ 'claude-code': 'anthropic', codex: 'openai' };

/**
 * The model a harness used when it does not name it: the one the job asked for, else `<harness>:default` — the harness's
 * own default, which it did not say. A `provider/model` name (opencode, omp) is split: the provider goes on the event.
 */
export function modelNamed(harness: Harness, requested: string | undefined): { model: string; provider?: string } {
  if (!requested) return { model: `${harness}:default` };
  const slash = requested.indexOf('/');
  return slash > 0 ? { model: requested.slice(slash + 1), provider: requested.slice(0, slash) } : { model: requested };
}

/**
 * An identifier as an event may keep it: a model, a request, session or turn id, an account label. Anything else — longer
 * than 200 characters, or with a space or other character no identifier has — is dropped, so no text gets into an event.
 */
export function ident(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 && v.length <= 200 && /^[\w.:@/[\]+-]+$/.test(v) ? v : undefined;
}

/** The model a job asked its harness for: model routing's choice (issue #2848), else its payload's; undefined: the harness's default. */
export function requestedModelOf(job: { spec: { modelRoute?: { model: string }; payload: Record<string, unknown> } }): string | undefined {
  const m = job.spec.modelRoute?.model || job.spec.payload.model;
  return typeof m === 'string' && m ? m : undefined;
}

/**
 * A served model is the requested one when it names it — `claude-opus-5-5-20261101` and `claude-opus-5-5[1m]` serve
 * `claude-opus-5-5` —, or when the request is an alias (a name with no `-`) that is one part of the served name:
 * `claude-sonnet-5-5` serves `sonnet`, not `opus`.
 */
export const serves = (served: string, requested: string): boolean =>
  served === requested || served.startsWith(`${requested}-`) || served.startsWith(`${requested}[`) || (!requested.includes('-') && served.replace(/\[[^\]]*\]$/, '').split('-').includes(requested));

/** A tool or prompt hash as an event keeps it (`toolHashOf`, `promptHashOf`): 16 hex characters. */
export const CALL_HASH = /^[0-9a-f]{16}$/;
const hash = (v: unknown): string | undefined => (typeof v === 'string' && CALL_HASH.test(v) ? v : undefined);

/** A time as an event keeps it: an ISO time only. */
export const isoTime = (v: unknown): string | undefined => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(v) ? v : undefined);

/** What prices a call: its counts, the part of its output that was reasoning, and its speed and service tier. */
export type PricedCall = TokenCounts & { reasoning?: number; speed?: string; serviceTier?: string };

/**
 * The list-price equivalent in US dollars of one model call (issue #3021 part 5), at the price of `model` valid on the day of
 * `at`: its reasoning tokens at the price's reasoning price (else its output price), times its `region`, times the
 * multiplier its speed (`fast`) or service tier (`flex`, `batch`) names, when the price has one. Undefined: no price.
 */
export function callCostUsd(model: string, c: PricedCall, pricing: Pricing = SHIPPED_PRICING, at?: string): number | undefined {
  const p = pricing.priceOf(model, at);
  if (!p) return undefined;
  const hour = Math.min(c.cacheWrite1h ?? 0, c.cacheWrite), reasoning = Math.min(c.reasoning ?? 0, c.output);
  const tokens = c.input * p.input + (c.output - reasoning) * p.output + reasoning * (p.reasoning ?? p.output) + c.cacheRead * p.cacheRead
    + (c.cacheWrite - hour) * p.cacheWrite5m + hour * p.cacheWrite1h;
  const named = PRICE_MULTIPLIERS.filter((m) => c.speed === m || c.serviceTier === m).reduce((x, m) => x * (p[m] ?? 1), 1);
  return (tokens * (p.region ?? 1) * named) / 1_000_000;
}

/** A call as an event: its counts and ids checked, its cost by `pricing` (the user's price book) at the time of the call. */
export function usageEvent(call: UsageCall, at: Omit<UsageEvent, Exclude<keyof UsageCall, 'provider' | 'speed'> | 'costUsd'>, pricing: Pricing = SHIPPED_PRICING): UsageEvent | undefined {
  const id = ident(call.id), model = ident(call.model);
  if (!id || !model || !isHarness(at.harness)) return undefined;
  const speed = ident(call.speed) ?? ident(at.speed);
  const cost = callCostUsd(model, { ...call, ...(speed ? { speed } : {}) }, pricing, isoTime(call.at) ?? at.readAt);
  const time = isoTime(call.at), turn = ident(call.turn), tier = ident(call.serviceTier), requested = ident(at.requestedModel), account = ident(at.account);
  return {
    id, model, input: call.input, output: call.output, cacheRead: call.cacheRead, cacheWrite: call.cacheWrite,
    ...(call.cacheWrite1h ? { cacheWrite1h: call.cacheWrite1h } : {}), ...(call.reasoning ? { reasoning: call.reasoning } : {}),
    ...(time ? { at: time } : {}), ...(turn ? { turn } : {}), ...(call.durationMs !== undefined ? { durationMs: call.durationMs } : {}),
    ...(call.status ? { status: call.status } : {}), ...(call.retries ? { retries: call.retries } : {}), ...(call.toolCalls ? { toolCalls: call.toolCalls } : {}),
    ...(tier ? { serviceTier: tier } : {}), ...(hash(call.toolHash) ? { toolHash: call.toolHash! } : {}), ...(hash(call.promptHash) ? { promptHash: call.promptHash! } : {}),
    jobId: at.jobId, session: at.session, harness: at.harness, source: at.source, readAt: at.readAt,
    ...(ident(call.provider) ?? at.provider ? { provider: ident(call.provider) ?? at.provider } : {}), ...(requested ? { requestedModel: requested } : {}),
    ...(ident(at.effort) ? { effort: at.effort } : {}), ...(speed ? { speed } : {}),
    ...(ident(at.machineId) ? { machineId: at.machineId } : {}), ...(account ? { account } : {}), ...(cost !== undefined ? { costUsd: cost } : {}),
  };
}

/** A kept event priced again by `pricing` at the time of its call, as a read shows it: a price changed since it was kept counts. */
export function pricedEvent(e: UsageEvent, pricing: Pricing): UsageEvent {
  const { costUsd: _, ...rest } = e, cost = callCostUsd(e.model, e, pricing, e.at ?? e.readAt);
  return cost === undefined ? rest : { ...rest, costUsd: cost };
}

/** A filter of the usage events; `before`: the paging cursor, the last event of the page before (`<at>|<id>`). */
export interface UsageEventQuery { jobId?: string; jobIds?: readonly string[]; harness?: string; model?: string; since?: string; until?: string; before?: string; limit?: number }

/** A model call as a replay reads it (issue #3023, the "would have fired" preview): counts and model names only (part 28). */
export interface ReplayCall { jobId: string; id: string; at: string; model: string; requestedModel?: string; harness?: string; reasoning?: number; tokens: number; costUsd: number; retries: number; input: number; output: number; cacheRead: number; cacheWrite: number; toolHash?: string; promptHash?: string }

export interface UsageEventRepository {
  /**
   * The events not kept yet, by job and id: an event read again is passed over. Answers how many were new. `retentionDays`:
   * their job's routing policy keeps them that many days at most (issue #3020 part 8), so `prune` removes each one after it.
   */
  add(events: readonly UsageEvent[], retentionDays?: number): number;
  /**
   * Gives `promptHash` to the first event of the job's session at or after `since` from one of `sources` that has no prompt
   * hash (issue #3023 part 34: a print turn the receiver or the model proxy kept, whose answer knows the prompt the hopper
   * sent). True when one was marked.
   */
  markPrompt(jobId: string, session: string, since: string, sources: readonly UsageSource[], promptHash: string): boolean;
  /** The jobs that have an event; with `since`, an event at or after it. */
  jobIds(since?: string): string[];
  /** The tokens and the estimated cost of the events in each window (after `from`, up to and with `to`), of these jobs or all. */
  windowTotals(windows: readonly { from: string; to: string }[], jobIds?: readonly string[]): { tokens: number; costUsd: number }[];
  /** The events the filter keeps, newest first. */
  list(q?: UsageEventQuery): UsageEvent[];
  /** The tokens and the estimated cost by minute (`minuteOf` its time) of the events after `from`, up to and with `to`, of these jobs or all. */
  minuteTotals(from: string, to: string, jobIds?: readonly string[]): { minute: number; tokens: number; costUsd: number }[];
  /**
   * Each of `models`' calls at or after `since` and before `until`, of these jobs or all: how many, and how many used reasoning tokens
   * (issue #3023 part 16, the rogue prompt rule's reasoning baseline). A model with no call is not in the answer.
   */
  modelBaseline(models: readonly string[], since: string, until: string, jobIds?: readonly string[]): ({ model: string } & ReasoningBaseline)[];
  /**
   * The calls at or after `since` and before `until`, of these jobs or all: how many, and the median of their contexts (input,
   * cache reads and cache writes; 0 with no call). Issue #3023 part 17, the rogue prompt rule's size baseline.
   */
  contextBaseline(since: string, until: string, jobIds?: readonly string[]): SizeBaseline;
  /**
   * The minutes with use of each job at or after `since` and before `until`, of these jobs or all: how many, and the median of
   * their tokens and of their estimated cost (0 with none). Issue #3023 part 22, the spike rule per job's usual minute.
   */
  minuteBaseline(since: string, until: string, jobIds?: readonly string[]): MinuteBaseline;
  /**
   * The calls at or after `since` and before `until`, of these jobs or all: how many, and which of `models` and of `harnesses`
   * they used, each in name order. Issue #3023 part 18, the rogue prompt rule's new model or harness baseline.
   */
  seenBaseline(models: readonly string[], harnesses: readonly string[], since: string, until: string, jobIds?: readonly string[]): { calls: number; models: string[]; harnesses: string[] };
  /** The model calls at or after `since`, up to and with `until`, by job, then time, then id; at most `limit`. */
  replayCalls(since: string, until: string, limit: number): ReplayCall[];
  /** The usage stats' sums per bucket and group, and with `cost` the token sums each price reads (issue #3076). */
  stats(q: UsageStatsQuery): { sums: UsageStatsSums[]; prices: UsagePriceSums[] };
  /** The events kept after the watermark `after`, in the order kept (issue #3076). */
  pull(q: UsagePullQuery): (UsageEvent & { seq: number })[];
  /**
   * Removes the events from before `before` (an ISO time; an event with no time of its own by its read time), and those whose
   * job's retention ended before `now`. Answers how many.
   */
  prune(before: string, now: string): number;
}

/** An event's paging key: its time (its read time when it has none) and its id. */
export const cursorOf = (e: UsageEvent): string => `${e.at ?? e.readAt}|${e.id}`;

/** A job's events summed per model, as the token ledger counts them: to check that the two agree. */
export function eventTotals(events: readonly UsageEvent[]): Map<string, TokenCounts & { calls: number }> {
  const out = new Map<string, TokenCounts & { calls: number }>();
  for (const e of events) {
    const was = out.get(e.model) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 };
    out.set(e.model, { input: was.input + e.input, output: was.output + e.output, cacheRead: was.cacheRead + e.cacheRead, cacheWrite: was.cacheWrite + e.cacheWrite, calls: was.calls + 1 });
  }
  return out;
}
