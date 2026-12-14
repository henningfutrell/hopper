// One escalation level's call (design.md "Question pipeline"): aborted by cancel, a human answer, shutdown, or the stage
// timeout; a throw is an error. `inflight` holds its abort controller while it runs, so the service can abort it.
import { isAgentCallSubsystem, jobCallScope, type AgentCalls, type AgentCallScope, type AgentCallUse, type RoutedAgent } from '../domain/agent-calls.ts';
import { EFFORTS, type Effort } from '../domain/routing-policy.ts';
import type { AnswerRequest, LevelAgent, ReviewRequest } from '../domain/escalation-ports.ts';
import type { UserStore } from '../domain/store.ts';

/** Runs `fn` for question `id`; past `timeoutMs` it is aborted and counts as an error. */
export async function callLevel<T>(inflight: Map<string, AbortController>, id: string, timeoutMs: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T | { error: string }> {
  const ac = new AbortController();
  inflight.set(id, ac);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<{ error: string }>((resolve) => {
    timer = setTimeout(() => {
      ac.abort('timeout');
      resolve({ error: `timeout after ${timeoutMs}ms` });
    }, timeoutMs);
  });
  try {
    return await Promise.race([fn(ac.signal).catch((e: unknown) => ({ error: `threw: ${e instanceof Error ? e.message : String(e)}` })), timeout]);
  } finally {
    clearTimeout(timer);
    if (inflight.get(id) === ac) inflight.delete(id);
  }
}

/**
 * What a level's call record names: the recorder, the caller (`questions`, `review`), the level, and where the call belongs.
 * A level whose `harness` is `claude-code` is routed (issue #3329): the agent routes pick its agent, tier `strong`.
 */
export interface LevelRecord { calls?: AgentCalls | undefined; subsystem: string; level: { name: string; model?: string; harness?: string }; scope: AgentCallScope; timeoutMs: number }

/**
 * A level's call, recorded through the recorded agent-call API (issue #3319): class `supporting`, caller `<subsystem>:<level>`
 * (the subsystem alone when the level's name does not fit), the hopper as actor; its prompt what the level was given (`ask`,
 * as JSON), its answer the reply; a reply `{ error }` is recorded as an error, or a timeout or a cancel by its signal. The
 * call and its reply are as without the record. A routed level gets the agent the routes picked (`fn`'s `agent`): its model
 * and effort, else its fallback's after an error. No recorder: `fn` alone, on the level's own agent.
 */
export function recordedLevel<T extends object>(r: LevelRecord, ask: Record<string, unknown>, fn: (signal: AbortSignal, agent?: LevelAgent) => Promise<T | { error: string }>): (signal: AbortSignal) => Promise<T | { error: string }> {
  const calls = r.calls;
  if (!calls) return async (signal) => withoutUse(await fn(signal));
  const named = `${r.subsystem}:${r.level.name}`, routed = r.level.harness === 'claude-code' && isAgentCallSubsystem(named);
  return (signal) => calls.record<T | { error: string }>({
    class: 'supporting', caller: { subsystem: isAgentCallSubsystem(named) ? named : r.subsystem, actor: { kind: 'hopper' } },
    callee: { ...(r.level.harness ? { harness: r.level.harness } : {}), ...(r.level.model ? { requestedModel: r.level.model } : {}) }, scope: r.scope, prompt: JSON.stringify(ask, null, 2), timeoutMs: r.timeoutMs,
    ...(routed ? { route: { tier: 'strong' as const, own: { model: r.level.model } } } : {}),
  }, async (s, agent) => {
    const reply = await fn(s, agent?.model ? levelAgent(agent, agent.model) : undefined);
    if ('error' in reply && typeof reply.error === 'string') {
      const outcome = s.aborted ? (s.reason === 'timeout' ? 'timeout' : 'cancelled') : 'error';
      return { value: reply, outcome, error: reply.error };
    }
    // The tokens and cost go on the record only (issue #3321): the reply goes on as it was before.
    const { use, ...value } = reply as T & { use?: AgentCallUse };
    const { model, machine: _machine, ...said } = value as T & { model?: unknown; machine?: unknown };
    return { value: value as T, text: JSON.stringify(said), ...(typeof model === 'string' ? { callee: { model } } : {}), ...(use ? { use } : {}) };
  }, signal);
}

/** A reply without its tokens and cost: they are for the call's record only (issue #3321). */
function withoutUse<T extends object>(reply: T | { error: string }): T | { error: string } {
  if (!('use' in reply)) return reply;
  const { use: _use, ...rest } = reply as T & { use?: unknown };
  return rest as T;
}

/** The level's agent from the routed one: its model (a level's route always names one), and its effort when it is one a level takes. */
const levelAgent = (a: RoutedAgent, model: string): LevelAgent => ({ model, ...((EFFORTS as readonly string[]).includes(a.effort ?? '') ? { effort: a.effort as Effort } : {}) });

/** Where a level's call for a job belongs: the job, with its repository and issue while the store has it. */
export function jobScopeIn(store: Pick<UserStore, 'jobs'>, jobId: string): AgentCallScope {
  const job = store.jobs.get(jobId);
  return job ? jobCallScope(job) : { jobId };
}

/** What a question level was given, for its record: the request with the question's text and output, never its logins. */
export function questionAsked(req: AnswerRequest): Record<string, unknown> {
  const { logins: _logins, question, ...given } = req;
  return { question: question.text, recentOutput: question.recentOutput, ...given };
}

/** What a reviewer level was given, for its record: the request with the item's id in place of the item, never its logins. */
export function reviewAsked(req: ReviewRequest): Record<string, unknown> {
  const { logins: _logins, item, ...given } = req;
  return { ...given, item: item.id };
}
