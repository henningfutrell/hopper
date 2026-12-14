// A job agent's calls as agent-call records (issue #3319 part 3, design.md "Agent-call records: the job agents"): one `job`
// record for each run of a job's agent, from the run's start to its end, caller `job`, the job's agent the actor. Its
// dialogue is the run's turns of the agent session (as the job's transcript reads it); its tokens and cost are those of the
// usage events of the run, which it links. A call the model proxy recorded (`model-proxy`) links its own usage event, so
// the run's record leaves the proxy's events out: each usage event is linked by one record. Pure.
import type { AgentCallBegin, AgentCallDone, AgentCallUse, AgentCallUsageRef } from './agent-calls.ts';
import { jobCallScope } from './agent-calls.ts';
import type { ExecutionOutcome } from './ports.ts';
import { resultText } from './room-watcher-run.ts';
import type { TranscriptTurn } from './transcript.ts';
import type { Job } from './types.ts';
import { requestedModelOf, type UsageEvent } from './usage-events.ts';

/** The caller of a job agent's run record. */
export const JOB_CALL_SUBSYSTEM = 'job';
/** The caller of a call the model proxy carried (issue #3108). */
export const MODEL_PROXY_SUBSYSTEM = 'model-proxy';
/** At most this many usage events a run's record links, the newest; its tokens count all it read. */
export const JOB_CALL_EVENT_LINKS = 1000;
/** At most this many usage events of a run are read for its record. */
export const JOB_CALL_EVENTS_READ = 20_000;

/**
 * What `begin` records as a job's run starts: the job's agent as actor, its harness and the model it asks for; `route`, the
 * `job` agent route that picked its agent at intake (`spec.agentRoute`, issue #3329 part 5), with its fallback and why.
 */
export function jobRunBegin(job: Job, harness: string, provider?: string): AgentCallBegin {
  const model = requestedModelOf(job);
  const route = job.spec.agentRoute ? (({ agent: _agent, ...use }) => use)(job.spec.agentRoute) : undefined;
  return {
    class: 'job', caller: { subsystem: JOB_CALL_SUBSYSTEM, actor: { kind: 'agent', id: job.id } },
    callee: { harness, ...(provider ? { provider } : {}), ...(model ? { requestedModel: model } : {}) },
    scope: jobCallScope(job), ...(route ? { route } : {}),
  };
}

/**
 * How a run ended, for its record: its outcome and the hopper's cancel. `moved`: it left its machine to run again, and why.
 * `parked`: the hopper parked it (a preemption), to run again later.
 */
export type JobRunEnd = { outcome: ExecutionOutcome; cancelled?: boolean } | { moved: string } | { parked: string };

/** The use of a run's usage events: their tokens and, where each has one, their cost. */
export function eventsUse(events: readonly UsageEvent[]): AgentCallUse | undefined {
  if (events.length === 0) return undefined;
  const use: AgentCallUse = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let cost: number | undefined;
  for (const e of events) {
    use.input += e.input; use.output += e.output; use.cacheRead += e.cacheRead; use.cacheWrite += e.cacheWrite;
    if (typeof e.costUsd === 'number') cost = (cost ?? 0) + e.costUsd;
  }
  return cost === undefined ? use : { ...use, costUsd: cost };
}

/**
 * How a job's run ended, for `AgentCalls.end`: the job's prompt; the run's turns of its agent session (those from the run's
 * start, `since`); its usage events but the model proxy's, linked, and their tokens and cost; the model that served the last
 * of them. `answered` when the run finished, or ended with a question, a report or a wait (the agent answered and stopped);
 * `cancelled` when the hopper cancelled or parked it; `error` when it failed, or left its machine to run again.
 */
export function jobRunDone(job: Job, end: JobRunEnd, turns: readonly TranscriptTurn[], events: readonly UsageEvent[], since?: string): AgentCallDone {
  const prompt = typeof job.spec.payload.prompt === 'string' ? job.spec.payload.prompt : '';
  const own = turns.filter((t) => !since || !t.at || t.at >= since);
  const used = events.filter((e) => e.source !== 'proxy');
  const use = eventsUse(used), last = used.at(-1);
  const usageEvents: AgentCallUsageRef[] = used.slice(-JOB_CALL_EVENT_LINKS).map((e) => ({ jobId: e.jobId, session: e.session, id: e.id }));
  const linked = { ...(own.length ? { turns: own } : {}), ...(use ? { use } : {}), ...(usageEvents.length ? { usageEvents } : {}), ...(last ? { callee: { model: last.model } } : {}) };
  if ('parked' in end) return { prompt, outcome: 'cancelled', error: end.parked, ...linked };
  if ('moved' in end) return { prompt, outcome: 'error', error: `the run left its machine: ${end.moved}`, ...linked };
  if (end.cancelled) return { prompt, outcome: 'cancelled', ...linked };
  const o = end.outcome;
  if (o.kind === 'failed') return { prompt, outcome: 'error', error: o.error, ...linked };
  const text = o.kind === 'finished' ? resultText(o.result) : o.kind === 'question' ? o.question.text : o.kind === 'paused' ? o.why : '';
  return { prompt, outcome: 'answered', ...(text && !own.length ? { text } : {}), ...linked };
}
