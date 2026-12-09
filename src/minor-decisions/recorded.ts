// A Jev call, recorded (issue #3319, design.md "Agent-call records"): each decider call goes through the recorded agent-call
// API — class `supporting`, caller `jev:<decision point>`, the hopper as actor, callee Jev through TypeSafe —, its prompt the
// options, the facts and what to decide (as JSON), its answer the pick (as JSON). A pick that is no pick is recorded as an
// error, or as a timeout when the deadline aborted it. The call and its answer are as without the record.
import type { AgentCalls, AgentCallScope } from '../domain/agent-calls.ts';
import type { DecisionPoint } from '../domain/types.ts';
import { JEV_MODEL } from './jev.ts';

export interface JevRecord { calls?: AgentCalls | undefined; point: DecisionPoint; scope?: AgentCallScope; timeoutMs: number }

export function recordedJev<T extends { ok: true } | { ok: false; why: string }>(r: JevRecord, ask: object, call: (signal: AbortSignal) => Promise<T>): (signal: AbortSignal) => Promise<T> {
  const calls = r.calls;
  if (!calls) return call;
  return (signal) => calls.record({
    class: 'supporting', caller: { subsystem: `jev:${r.point}`, actor: { kind: 'hopper' } }, callee: { provider: 'typesafe', requestedModel: JEV_MODEL },
    ...(r.scope ? { scope: r.scope } : {}), prompt: JSON.stringify(ask, null, 2), timeoutMs: r.timeoutMs,
  }, async (s) => {
    const answer = await call(s);
    const text = JSON.stringify(answer);
    return answer.ok ? { value: answer, text } : { value: answer, text, outcome: s.aborted ? 'timeout' : 'error', error: answer.why };
  }, signal);
}
