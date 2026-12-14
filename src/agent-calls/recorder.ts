// The recorded agent-call API (issue #3317, design.md "Agent-call records"): every agent or model call the hopper starts, or
// that passes through it, goes through `record`. The record is written `started` before the call, as a question level's call
// is (`startCall`, src/questions/calls.ts), and completed once when it ends: its dialogue scrubbed of secrets as a checkpoint
// is — by pattern, and the vault secrets of its job and the caller's own by value —, held to the size cap and gzip-compressed;
// its tokens, cost, end time and outcome. A record the hopper's stop left `started` is marked cut off by the sweep once its
// deadline passed. A recording seam only: `run` reaches the model as its caller always did. With a route (issue #3329), the
// recorder picks the agent `run` runs on from the agent routes, takes the route's fallback when that agent is unavailable,
// and keeps on the record which entry picked it.
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import {
  AGENT_CALL_DEADLINE_MS, AGENT_CALL_GRACE_MS, AGENT_CALL_RUN_DEADLINE_MS, agentCallRetentionCut, agentCallSettingsOf, cappedDialogue, oneTurnDialogue,
  type AgentCallAnswer, type AgentCallAsk, type AgentCallBegin, type AgentCallCallee, type AgentCallDialogue, type AgentCallEnd, type AgentCallRepository, type AgentCalls,
  type AgentCallScope, type AgentCallSettings, type AgentRouteAsk, type RoutedAgent,
} from '../domain/agent-calls.ts';
import { agentCallSearchText } from '../domain/agent-call-audit.ts';
import { resolveAgentRoute, type AgentRoute, type AgentRouteUse, type ResolvedRoute } from '../domain/agent-routes.ts';
import type { EffectiveGuard } from '../domain/routing-policy.ts';
import type { Clock } from '../domain/ports.ts';
import { maskHeld, scrubSessionLog } from '../secrets/mask.ts';

/** At most this many characters of a call's error. */
const ERROR_MAX = 1000;
/** The least time between two sweeps a call starts. */
export const AGENT_CALL_SWEEP_MS = 3_600_000;

export interface AgentCallOptions {
  repo: AgentCallRepository;
  settings: () => Partial<AgentCallSettings> | undefined;
  clock: Clock;
  /** The values of the vault secrets delivered to a job (issue #1957), masked by value in its calls' records. Default: none. */
  held?: (jobId: string) => Promise<readonly string[]> | readonly string[];
  warn?: (line: string) => void;
  id?: () => string;
  /** The agent routes as kept (issue #3329). Default: none kept, the shipped defaults. */
  routes?: () => readonly AgentRoute[];
  /** The routing policy's guardrails for a call of this scope (issue #3020): a routed agent they do not allow is unavailable. */
  guard?: (scope: AgentCallScope) => EffectiveGuard | undefined;
}

const calleeOf = (a: RoutedAgent): AgentCallCallee => ({ harness: a.harness, provider: a.provider, ...(a.model ? { requestedModel: a.model } : {}), ...(a.effort ? { effort: a.effort } : {}) });
/** How a reason names an agent: its model, else its harness. */
const nameOf = (a: RoutedAgent): string => a.model ?? a.harness;

/** A run that failed in a way its fallback may not: a timeout or a cancel ends the call. */
const mayFallBack = (outcome: AgentCallEnd): boolean => outcome === 'error';

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** How a throw of a call ended it. */
function endOf(e: unknown, signal: AbortSignal): AgentCallEnd {
  const name = e instanceof Error ? e.name : '';
  if (name === 'TimeoutError') return 'timeout';
  if (signal.aborted || name === 'AbortError') return 'cancelled';
  return 'error';
}

/** The dialogue of an answer: its turns with the ask's prompt first, else the prompt and its text as one turn. */
function dialogueOf<T>(prompt: string, a: Partial<AgentCallAnswer<T>>, at: string): AgentCallDialogue {
  if (!a.turns?.length) return oneTurnDialogue(prompt, a.text, at);
  const [first, ...rest] = a.turns;
  return { turns: [{ ...first!, prompt: first!.prompt ?? prompt }, ...rest] };
}

/** What completing a record needs of its call: the prompt, its job, the secrets its caller held and its subsystem (for a warning). */
type Completing = Pick<AgentCallAsk, 'prompt' | 'held'> & { jobId?: string | undefined; subsystem: string };

export function createAgentCalls(o: AgentCallOptions): AgentCalls {
  const id = o.id ?? randomUUID, warn = o.warn ?? ((line: string) => { console.warn(line); });
  let lastSweep = Number.NEGATIVE_INFINITY;
  const now = (): string => o.clock.now().toISOString();

  function sweep(): { cutOff: number; pruned: number } {
    lastSweep = o.clock.now().getTime();
    const s = agentCallSettingsOf(o.settings());
    return { cutOff: o.repo.cutOff(now()), pruned: o.repo.prune(agentCallRetentionCut(s, o.clock.now())) };
  }

  /** The record completed: the dialogue scrubbed, capped and packed. Never throws: a record not completed is said. */
  async function complete<T>(callId: string, ask: Completing, s: AgentCallSettings, a: Partial<AgentCallAnswer<T>>, outcome: AgentCallEnd, startedAt: string, route?: AgentRouteUse): Promise<void> {
    try {
      const fromJob = ask.jobId && o.held ? await o.held(ask.jobId) : [];
      const held = [...fromJob, ...(ask.held ?? [])];
      const scrubbed = JSON.parse(scrubSessionLog(JSON.stringify(dialogueOf(ask.prompt, a, startedAt)), held)) as AgentCallDialogue;
      const kept = cappedDialogue(scrubbed, s.maxRecordBytes), json = Buffer.from(JSON.stringify(kept), 'utf8');
      const error = a.error ? maskHeld(a.error, held).slice(0, ERROR_MAX) : undefined;
      o.repo.finish(callId, {
        endedAt: now(), outcome, ...(error ? { error } : {}), ...(a.callee ? { callee: a.callee } : {}),
        ...(a.use ? { use: a.use } : {}), ...(a.usageEvents ? { usageEvents: a.usageEvents } : {}), dialogue: gzipSync(json), dialogueBytes: json.length, truncated: kept.truncated === true,
        searchText: agentCallSearchText(kept, error), ...(route ? { route } : {}),
      });
    } catch (e) {
      warn(`hopper: the record of agent call ${callId} (${ask.subsystem}) was not completed: ${message(e)}`);
    }
  }

  /** The route of a caller and tier; undefined when the map holds no entry for the caller. Never throws. */
  function resolveFor(ask: AgentRouteAsk): ResolvedRoute | undefined {
    try {
      return resolveAgentRoute(o.routes?.() ?? [], ask.subsystem, ask.tier, ask.own, o.guard?.(ask.scope ?? {}));
    } catch (e) {
      warn(`hopper: the agent route of ${ask.subsystem} could not be read: ${message(e)}`);
      return undefined;
    }
  }

  /** The route of a routed ask; undefined when it names none, or the map holds no entry for its caller. Never throws. */
  const resolve = (ask: AgentCallAsk): ResolvedRoute | undefined =>
    (ask.route ? resolveFor({ subsystem: ask.caller.subsystem, tier: ask.route.tier, ...(ask.route.own ? { own: ask.route.own } : {}), ...(ask.scope ? { scope: ask.scope } : {}) }) : undefined);

  /**
   * `run` on the route's agent; on its fallback when the agent is blocked, or its run ended in an error. `taken`: the
   * fallback's reason, once it is taken. With no route, `run` alone.
   */
  async function routed<T>(route: ResolvedRoute | undefined, run: (signal: AbortSignal, agent?: RoutedAgent) => Promise<AgentCallAnswer<T>>, stop: AbortSignal, taken: (reason: string) => void): Promise<AgentCallAnswer<T>> {
    if (!route) return run(stop);
    if (route.blocked) {
      if (!route.fallback) throw new Error(`no agent may answer ${route.use.caller} (${route.use.tier}): ${route.blocked}`);
      taken(route.blocked);
      return run(stop, route.fallback);
    }
    let first: AgentCallAnswer<T>;
    try {
      first = await run(stop, route.agent);
    } catch (e) {
      if (!route.fallback || endOf(e, stop) !== 'error') throw e;
      taken(`${nameOf(route.agent)} failed: ${message(e)}`);
      return run(stop, route.fallback);
    }
    const outcome = first.outcome ?? (first.error ? 'error' : 'answered');
    if (!route.fallback || !mayFallBack(outcome) || stop.aborted) return first;
    taken(`${nameOf(route.agent)} failed: ${first.error ?? 'an error'}`);
    return run(stop, route.fallback);
  }

  /** A sweep when the last is an hour old; never throws. */
  function sweepNow(): void {
    if (o.clock.now().getTime() - lastSweep < AGENT_CALL_SWEEP_MS) return;
    try { sweep(); } catch (e) { warn(`hopper: the agent-call sweep failed: ${message(e)}`); }
  }

  /** The `started` record of a call, kept now: answers its id and start time. */
  function started(ask: AgentCallBegin, defaultMs: number): { callId: string; startedAt: string } {
    sweepNow();
    const callId = id(), startedAt = now();
    const deadlineAt = new Date(Date.parse(startedAt) + (ask.timeoutMs ?? defaultMs) + AGENT_CALL_GRACE_MS).toISOString();
    o.repo.start({ id: callId, class: ask.class, caller: ask.caller, callee: ask.callee, scope: ask.scope ?? {}, startedAt, deadlineAt, ...(ask.route ? { route: ask.route } : {}) });
    return { callId, startedAt };
  }

  return {
    sweep,
    async record<T>(ask: AgentCallAsk, run: (signal: AbortSignal, agent?: RoutedAgent) => Promise<AgentCallAnswer<T>>, signal?: AbortSignal): Promise<T> {
      const s = agentCallSettingsOf(o.settings()), stop = signal ?? new AbortController().signal;
      const route = resolve(ask);
      if (!s.on) return (await routed(route, run, stop, () => {})).value;
      sweepNow();
      const callId = id(), startedAt = now();
      const deadlineAt = new Date(Date.parse(startedAt) + (ask.timeoutMs ?? AGENT_CALL_DEADLINE_MS) + AGENT_CALL_GRACE_MS).toISOString();
      // Written before the call: a call the hopper's stop cuts off still leaves its record.
      o.repo.start({ id: callId, class: ask.class, caller: ask.caller, callee: route ? calleeOf(route.agent) : ask.callee, scope: ask.scope ?? {}, startedAt, deadlineAt, ...(route ? { route: route.use } : {}) });
      // The fallback taken: the record's callee is the fallback's, and its route says why.
      let fellBack: string | undefined;
      const callee = (said?: AgentCallCallee): AgentCallCallee | undefined => (fellBack !== undefined && route?.fallback ? { ...calleeOf(route.fallback), ...said } : said);
      const routeUse = (): AgentRouteUse | undefined => (route && fellBack !== undefined ? { ...route.use, fallback: { reason: maskHeld(fellBack, ask.held ?? []).slice(0, ERROR_MAX) } } : undefined);
      const done: Completing = { prompt: ask.prompt, jobId: ask.scope?.jobId, subsystem: ask.caller.subsystem, ...(ask.held ? { held: ask.held } : {}) };
      let answer: AgentCallAnswer<T>;
      try {
        answer = await routed(route, run, stop, (reason) => { fellBack = reason; });
      } catch (e) {
        const c = callee();
        await complete(callId, done, s, { error: message(e), ...(c ? { callee: c } : {}) }, endOf(e, stop), startedAt, routeUse());
        throw e;
      }
      const c = callee(answer.callee);
      await complete(callId, done, s, { ...answer, ...(c ? { callee: c } : {}) }, answer.outcome ?? (answer.error ? 'error' : 'answered'), startedAt, routeUse());
      return answer.value;
    },
    pick(ask) {
      const route = resolveFor(ask);
      if (!route) return undefined;
      // Blocked with a fallback: the fallback, and why. Blocked with none: the agent still, for the job's routing narrows it.
      if (route.blocked && route.fallback) return { agent: route.fallback, use: { ...route.use, fallback: { reason: route.blocked.slice(0, ERROR_MAX) } } };
      return { agent: route.agent, use: route.use };
    },
    begin(ask) {
      if (!agentCallSettingsOf(o.settings()).on) return;
      try { started(ask, AGENT_CALL_RUN_DEADLINE_MS); } catch (e) { warn(`hopper: the record of a ${ask.caller.subsystem} run was not started: ${message(e)}`); }
    },
    async end(run, done) {
      try {
        // Found now, before `done` is awaited: a later run's record of the same job is never the one completed.
        const open = o.repo.list({ jobId: run.jobId, subsystem: run.subsystem, outcome: 'started', limit: 1 })[0];
        if (!open) return;
        const { prompt, held, outcome, ...answer } = await done;
        await complete(open.id, { prompt, jobId: run.jobId, subsystem: run.subsystem, ...(held ? { held } : {}) }, agentCallSettingsOf(o.settings()), answer, outcome, open.startedAt);
      } catch (e) {
        warn(`hopper: the record of the ${run.subsystem} run of job ${run.jobId} was not completed: ${message(e)}`);
      }
    },
  };
}
