// Agent-call records (issue #3317, design.md "Agent-call records"): one record for each agent or model call the hopper
// starts or that passes through it — who called (the caller), who answered (the callee), the project, repository, job and
// issue it belongs to, its class, its tokens and cost, its time and outcome, and its dialogue. The record is written as
// `started` before the call and completed once when it ends, so a call a restart cut off still leaves a record. Records are
// append-only: only the retention sweep removes one. The usage events stay the token rollup: a record points at its usage
// events and never counts them again. Pure.
import type { AgentRouteTier, AgentRouteUse, RouteOwn } from './agent-routes.ts';
import { resultText } from './room-watcher-run.ts';
import { printTurnTokenUse } from './token-usage.ts';
import type { TranscriptTurn } from './transcript.ts';
import type { Job } from './types.ts';

/** `job`: a job agent's own call. `supporting`: every support call around the jobs (a question level, a review, a TL;DR, …). */
export const AGENT_CALL_CLASSES = ['job', 'supporting'] as const;
export type AgentCallClass = (typeof AGENT_CALL_CLASSES)[number];

/**
 * `started`: the call runs, or the hopper stopped during it and the sweep did not see it yet. `cut_off`: the hopper stopped
 * during the call (a restart), and the sweep marked it so once its time ran out. The others: how the call ended.
 */
export const AGENT_CALL_OUTCOMES = ['started', 'answered', 'error', 'timeout', 'cancelled', 'cut_off'] as const;
export type AgentCallOutcome = (typeof AGENT_CALL_OUTCOMES)[number];
/** The outcomes of a call that ended while the hopper ran. */
export type AgentCallEnd = Exclude<AgentCallOutcome, 'started' | 'cut_off'>;

/**
 * The part of the hopper that started a call: a short name (`room-watcher`, `questions`, `review`, `fencing`, `job`), with a
 * qualifier after a colon where one part has several (`jev:intake-order`, `router:gate-router`, `plugin:<id>`).
 */
export const AGENT_CALL_SUBSYSTEM = /^[a-z][a-z0-9-]{0,63}(?::[A-Za-z0-9._-]{1,128})?$/;
export const isAgentCallSubsystem = (v: unknown): v is string => typeof v === 'string' && AGENT_CALL_SUBSYSTEM.test(v);

/** Who acted: a person (by their user or account id), an agent (by its job or grant id), or the hopper itself. */
export type AgentCallActor = { kind: 'person'; id: string } | { kind: 'agent'; id: string } | { kind: 'hopper' };

/** The caller: the subsystem or plugin that started the call, and who acted. */
export interface AgentCallCaller { subsystem: string; actor: AgentCallActor }

/**
 * The callee: the agent or model that answered. `harness`: the agent CLI (`claude-code`, `codex`, …), when one ran it;
 * `provider`: the model provider (`anthropic`, `openai`); `requestedModel`: the model the call asked for; `model`: the model
 * that served it, when known; `effort`: the reasoning effort asked for.
 */
export interface AgentCallCallee { harness?: string; provider?: string; requestedModel?: string; model?: string; effort?: string }

/** Where a call belongs, when it belongs somewhere: a supporting call made for one job names that job. */
export interface AgentCallScope { project?: string; repo?: string; jobId?: string; issue?: string }

/** Where a writer's call comes from (issue #3319): the caller's subsystem when it is not the writer's own, and where the call belongs. */
export interface AgentCallSite { subsystem?: string; scope?: AgentCallScope }

/** Where a call made for a job belongs: the job, and its repository and issue when it has them. */
export function jobCallScope(job: { id: string; source?: { repo?: string; number?: number } }): AgentCallScope & { jobId: string } {
  const repo = job.source?.repo, n = job.source?.number;
  return { jobId: job.id, ...(repo ? { repo } : {}), ...(repo && n !== undefined ? { issue: `${repo}#${n}` } : {}) };
}

/** A call's tokens, cache read and cache write apart, and its cost in USD where it is known. */
export interface AgentCallUse { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd?: number }

/**
 * A print-mode run's use from the `claude` CLI's JSON result (issue #3321): every model's counts summed, and the cost it said;
 * undefined when it said neither, so the call's use stays unknown.
 */
export function printCallUse(result: unknown, at = new Date().toISOString()): AgentCallUse | undefined {
  const use = printTurnTokenUse(result, { first: at, last: at });
  const cost = (result as { total_cost_usd?: unknown } | null)?.total_cost_usd;
  if (!use && typeof cost !== 'number') return undefined;
  const sum = (k: 'input' | 'output' | 'cacheRead' | 'cacheWrite'): number => (use?.models ?? []).reduce((n, m) => n + m[k], 0);
  return { input: sum('input'), output: sum('output'), cacheRead: sum('cacheRead'), cacheWrite: sum('cacheWrite'), ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}) };
}

/** A usage event a record points at: its key in the usage events (`job_id`, `session`, `id`). */
export interface AgentCallUsageRef { jobId: string; session: string; id: string }

/**
 * The dialogue of a call, as the transcript reader splits a session: the first turn's prompt is the call's prompt; each turn
 * holds the agent's text, reasoning, tool calls and results, and subagents. `truncated`: turns were left out at the size cap.
 */
export interface AgentCallDialogue { turns: TranscriptTurn[]; truncated?: true }

/**
 * What a record holds when its call starts. `deadlineAt`: when the sweep may mark it cut off if it is still `started`. `route`:
 * the agent-route entry that picked its callee (issue #3329), when the map picked it.
 */
export interface AgentCallStart {
  id: string; class: AgentCallClass; caller: AgentCallCaller; callee: AgentCallCallee; scope: AgentCallScope; startedAt: string; deadlineAt: string; route?: AgentRouteUse;
}

/**
 * What completes a record. `callee`: what the call learned of its callee (the served model), over what the start said.
 * `dialogue`: gzip of the scrubbed dialogue's JSON; `dialogueBytes`: its size before gzip. `error`: masked, at most 1000 characters.
 */
export interface AgentCallFinish {
  endedAt: string; outcome: AgentCallEnd | 'cut_off'; error?: string; callee?: AgentCallCallee; use?: AgentCallUse; usageEvents?: readonly AgentCallUsageRef[];
  dialogue?: Buffer; dialogueBytes?: number; truncated?: boolean;
  /** The text a search of the audit reads (issue #3322, `agentCallSearchText`), lower case. */
  searchText?: string;
  /** The route as the call ended: with its fallback and why, when the call took it (issue #3329). */
  route?: AgentRouteUse;
}

/** A record as kept, without its dialogue (`AgentCallRepository.dialogue` reads it). */
export interface AgentCallRecord extends AgentCallStart {
  outcome: AgentCallOutcome; endedAt?: string; durationMs?: number; error?: string; use?: AgentCallUse; usageEvents: AgentCallUsageRef[];
  dialogueBytes?: number; truncated?: true;
}

/** `noJob`: only the calls that name no job; `before`: only those that started before it (issue #3320, a day's archive). */
export interface AgentCallQuery {
  jobId?: string; noJob?: boolean; subsystem?: string; class?: AgentCallClass; outcome?: AgentCallOutcome; since?: string; before?: string; limit?: number;
  /** The audit's filters (issue #3322, `AgentCallAuditFilter`): `caller`, the subsystem or its qualified forms; `callee`, its harness, provider or a model; `withJob`, only the calls that name a job; `words`, each in its searchable text; `olderThan`, the records after this one, newest first. */
  caller?: string; callee?: string; project?: string; repo?: string; issue?: string; withJob?: boolean; words?: readonly string[]; olderThan?: { startedAt: string; id: string };
}

export interface AgentCallRepository {
  /** Keeps a new `started` record. */
  start(s: AgentCallStart): void;
  /** Completes a `started` record, once: false when there is none of that id, or it is complete already (append-only). */
  finish(id: string, f: AgentCallFinish): boolean;
  /** Marks each `started` record whose deadline is before `at` as `cut_off`, ended at `at`. Answers how many. */
  cutOff(at: string): number;
  get(id: string): AgentCallRecord | undefined;
  /** The dialogue of a record, gzip, as kept; undefined when it has none. */
  dialogue(id: string): Buffer | undefined;
  /** The records the query keeps, newest first; at most `limit` (default 100, at most 500). */
  list(q?: AgentCallQuery): AgentCallRecord[];
  /** Removes each complete record that started before `before`: the retention sweep, the only removal. Answers how many. */
  prune(before: string): number;
  /** The jobs of the records that ended after `at`, each once; null for records that name no job (issue #3320, the archive pass). */
  jobsEndedSince(at: string): (string | null)[];
  /**
   * The ended `supporting` records (issue #3321, the spend by caller and class) that started at or after `since` and before
   * `before`, or of the jobs `jobIds` names; each its id, caller, job, start, model and use. Not paged: the fields are small.
   */
  spend(q: { since?: string; before?: string; jobIds?: readonly string[] }): import('./call-spend.ts').SupportingSpend[];
}

/**
 * The knobs, an admin's in Settings: whether calls are recorded, how many days a record is kept, a record's size cap, and how
 * many days a transcript archive is kept (issue #3320), from its job's end, and how many days an entry of the audit read log is
 * kept (issue #3323), from its read.
 */
export interface AgentCallSettings { on: boolean; retentionDays: number; maxRecordBytes: number; archiveRetentionDays: number; readLogRetentionDays: number }
export const DEFAULT_AGENT_CALL_SETTINGS: AgentCallSettings = { on: true, retentionDays: 30, maxRecordBytes: 1024 * 1024, archiveRetentionDays: 365, readLogRetentionDays: 365 };
export const MAX_AGENT_CALL_RETENTION_DAYS = 3650;
export const MIN_AGENT_CALL_RECORD_BYTES = 4 * 1024;
export const MAX_AGENT_CALL_RECORD_BYTES = 16 * 1024 * 1024;

const within = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** The settings as kept, over the defaults; a value out of bounds is the default. */
export function agentCallSettingsOf(s: Partial<AgentCallSettings> | undefined): AgentCallSettings {
  const d = DEFAULT_AGENT_CALL_SETTINGS;
  return {
    on: typeof s?.on === 'boolean' ? s.on : d.on,
    retentionDays: within(s?.retentionDays, 1, MAX_AGENT_CALL_RETENTION_DAYS) ? s.retentionDays : d.retentionDays,
    maxRecordBytes: within(s?.maxRecordBytes, MIN_AGENT_CALL_RECORD_BYTES, MAX_AGENT_CALL_RECORD_BYTES) ? s.maxRecordBytes : d.maxRecordBytes,
    archiveRetentionDays: within(s?.archiveRetentionDays, 1, MAX_AGENT_CALL_RETENTION_DAYS) ? s.archiveRetentionDays : d.archiveRetentionDays,
    readLogRetentionDays: within(s?.readLogRetentionDays, 1, MAX_AGENT_CALL_RETENTION_DAYS) ? s.readLogRetentionDays : d.readLogRetentionDays,
  };
}

/** The time before which a record is past the retention. */
export const agentCallRetentionCut = (s: AgentCallSettings, now: Date): string => new Date(now.getTime() - s.retentionDays * 86_400_000).toISOString();

/**
 * The dialogue within `maxBytes` of JSON: whole turns from the first, while they fit; a turn that does not fit and every turn
 * after it are left out, and the dialogue is marked truncated. The first turn is kept at least as its prompt, cut to fit.
 */
export function cappedDialogue(d: AgentCallDialogue, maxBytes: number): AgentCallDialogue {
  const size = (x: AgentCallDialogue): number => Buffer.byteLength(JSON.stringify(x), 'utf8');
  if (size(d) <= maxBytes) return d;
  const turns: TranscriptTurn[] = [];
  for (const t of d.turns) {
    if (size({ turns: [...turns, t], truncated: true }) > maxBytes) break;
    turns.push(t);
  }
  if (turns.length === 0 && d.turns[0]) {
    const first = d.turns[0], prompt = first.prompt ?? '';
    // Half the cap for the prompt's characters: a character may take more than one byte of JSON.
    turns.push({ index: first.index, ...(first.at ? { at: first.at } : {}), prompt: prompt.slice(0, Math.max(0, Math.floor(maxBytes / 4))), parts: [], truncated: true });
  }
  return { turns, truncated: true };
}

/** The dialogue of a call that asked `prompt` and got `text` back, as one turn. */
export function oneTurnDialogue(prompt: string, text: string | undefined, at?: string): AgentCallDialogue {
  return { turns: [{ index: 0, ...(at ? { at } : {}), prompt, parts: text ? [{ kind: 'text', text }] : [] }] };
}

/**
 * The recorded agent-call API (`src/agent-calls/`): every agent or model call the hopper starts, or that passes through it,
 * goes through `record`. It is a recording seam, not a way to reach models: `run` makes the call as the caller always did.
 */
export interface AgentCallAsk {
  class: AgentCallClass; caller: AgentCallCaller; callee: AgentCallCallee; scope?: AgentCallScope;
  /** The call's prompt: the first turn of its dialogue. */
  prompt: string;
  /** How long the call may run: the sweep marks a record cut off after it. Default `AGENT_CALL_DEADLINE_MS`. */
  timeoutMs?: number;
  /** Secret values the caller holds for the call, masked by value in the record (the vault secrets of its job are added). */
  held?: readonly string[];
  /**
   * The call's tier (issue #3329): the recorder resolves its agent from the agent routes by the caller's subsystem and this
   * tier, and gives it to `run`; `own`, the model and effort the caller itself names, used where the route leaves them open.
   * The callee is then the route's agent. Absent: `callee` as the caller gives it, and `run` gets no agent.
   */
  route?: { tier: AgentRouteTier; own?: RouteOwn };
}

/** The agent a routed call runs on (issue #3329): the route's, or its fallback's. No model: an open caller's, which leaves it to the harness or the job's routing. */
export interface RoutedAgent { harness: string; provider: string; model?: string; effort?: string }

/** What `AgentCalls.pick` asks: the caller's subsystem, its tier, its own model and effort, and where the run belongs. */
export interface AgentRouteAsk { subsystem: string; tier: AgentRouteTier; own?: RouteOwn; scope?: AgentCallScope }

/** What a call answers its recorder besides its value. `outcome` default: `error` when `error` is set, else `answered`. */
export interface AgentCallAnswer<T> {
  value: T; outcome?: AgentCallEnd; error?: string;
  /** The agent's text, as one turn after the prompt, when `turns` is absent. */
  text?: string;
  /** The whole conversation, when the call has more than a prompt and a text; the first turn's prompt defaults to the ask's. */
  turns?: readonly TranscriptTurn[];
  callee?: AgentCallCallee; use?: AgentCallUse; usageEvents?: readonly AgentCallUsageRef[];
}

/** The default time a call may run before the sweep may mark its record cut off. */
export const AGENT_CALL_DEADLINE_MS = 30 * 60_000;
/** The time past a record's own timeout before it is its deadline: a call that ends late still completes its record. */
export const AGENT_CALL_GRACE_MS = 60_000;

export interface AgentCalls {
  /**
   * Records the call, then runs it: a `started` record first, completed when `run` ends with its dialogue, tokens, cost, end
   * time and outcome. A throw of `run` completes the record as `timeout` (a `TimeoutError`), `cancelled` (the signal was
   * aborted, or an `AbortError`) or `error`, and is thrown again. Off in Settings: `run` runs, and nothing is recorded.
   * With `ask.route`, `run` gets the agent the agent routes resolve (issue #3329): when that agent is unavailable — the
   * routing policy does not allow it, or its run ends in an error — `run` runs again on the route's fallback, and the record
   * says so and why. The map is read even when recording is off.
   */
  record<T>(ask: AgentCallAsk, run: (signal: AbortSignal, agent?: RoutedAgent) => Promise<AgentCallAnswer<T>>, signal?: AbortSignal): Promise<T>;
  /**
   * Two-phase recording (issue #3319), for a call that outlives one promise: a waiting room watcher run or a conductor turn,
   * a job that spans many checks and can span a restart. `begin` keeps the `started` record of the run's job now (nothing when
   * recording is off); `end`, on any host and after a restart too, completes the newest `started` record of that job and
   * subsystem, with the prompt and how the run ended. No such record (recording was off, or the sweep cut it off): nothing.
   * The record is found as `end` is called, before `done` is awaited (a job's run read as it ended, issue #3319 part 3).
   */
  begin(ask: AgentCallBegin): void;
  /**
   * The agent a run takes from the agent routes (issue #3329 part 3), picked before its job starts: a watcher run, a
   * conductor turn. The route's agent, else its fallback's when the routing policy does not allow it, with `use` saying so;
   * kept on the run's record through `begin`'s `route`. A run that fails is not run again on the fallback: the next run is
   * another job. Undefined: the map holds no entry for the caller. Never throws; the map is read even when recording is off.
   */
  pick(ask: AgentRouteAsk): { agent: RoutedAgent; use: AgentRouteUse } | undefined;
  end(run: { jobId: string; subsystem: string }, done: AgentCallDone | Promise<AgentCallDone>): Promise<void>;
  /** The sweep: each `started` record past its deadline marked cut off, and the records past the retention removed. */
  sweep(): { cutOff: number; pruned: number };
}

/** What `begin` records of a run: as an ask, without its prompt, for one job; `route`, the entry `pick` used, when it picked the run's agent. */
export type AgentCallBegin = Omit<AgentCallAsk, 'prompt' | 'held' | 'scope' | 'route'> & { scope: AgentCallScope & { jobId: string }; route?: AgentRouteUse };

/** How a run `begin` recorded ended: its prompt, its outcome and what it answered. */
export type AgentCallDone = Omit<AgentCallAnswer<unknown>, 'value' | 'outcome'> & { prompt: string; outcome: AgentCallEnd; held?: readonly string[] };

/** The longest a run `begin` records may take before the sweep may mark it cut off: a run is a job, and a job waits in the queue. */
export const AGENT_CALL_RUN_DEADLINE_MS = 24 * 3_600_000;

/**
 * How a run's job ended, for `AgentCalls.end`: its prompt (what the agent was sent), and its result as the answer when it
 * finished; `cancelled` when it was cancelled; else `error`, with its error or its state (`its job is gone` when it is).
 */
export function runDone(job: Job | undefined): AgentCallDone {
  const prompt = typeof job?.spec.payload.prompt === 'string' ? job.spec.payload.prompt : '';
  if (job?.status === 'finished') {
    const text = resultText(job.result);
    return { prompt, outcome: 'answered', ...(text ? { text } : {}) };
  }
  if (job?.status === 'cancelled') return { prompt, outcome: 'cancelled' };
  return { prompt, outcome: 'error', error: job ? (job.error ?? job.status) : 'its job is gone' };
}
