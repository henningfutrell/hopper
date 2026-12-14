// The recorded agent-call API (issue #3317, design.md "Agent-call records"): every agent or model call the hopper starts, or
// that passes through it, goes through `record`. The record is written `started` before the call, as a question level's call
// is (`startCall`, src/questions/calls.ts), and completed once when it ends: its dialogue scrubbed of secrets as a checkpoint
// is — by pattern, and the vault secrets of its job and the caller's own by value —, held to the size cap and gzip-compressed;
// its tokens, cost, end time and outcome. A record the hopper's stop left `started` is marked cut off by the sweep once its
// deadline passed. A recording seam only: `run` reaches the model as its caller always did.
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import {
  AGENT_CALL_DEADLINE_MS, AGENT_CALL_GRACE_MS, agentCallRetentionCut, agentCallSettingsOf, cappedDialogue, oneTurnDialogue,
  type AgentCallAnswer, type AgentCallAsk, type AgentCallDialogue, type AgentCallEnd, type AgentCallRepository, type AgentCalls, type AgentCallSettings,
} from '../domain/agent-calls.ts';
import { agentCallSearchText } from '../domain/agent-call-audit.ts';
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
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** How a throw of a call ended it. */
function endOf(e: unknown, signal: AbortSignal): AgentCallEnd {
  const name = e instanceof Error ? e.name : '';
  if (name === 'TimeoutError') return 'timeout';
  if (signal.aborted || name === 'AbortError') return 'cancelled';
  return 'error';
}

/** The dialogue of an answer: its turns with the ask's prompt first, else the prompt and its text as one turn. */
function dialogueOf<T>(ask: AgentCallAsk, a: Partial<AgentCallAnswer<T>>, at: string): AgentCallDialogue {
  if (!a.turns?.length) return oneTurnDialogue(ask.prompt, a.text, at);
  const [first, ...rest] = a.turns;
  return { turns: [{ ...first!, prompt: first!.prompt ?? ask.prompt }, ...rest] };
}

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
  async function complete<T>(callId: string, ask: AgentCallAsk, s: AgentCallSettings, a: Partial<AgentCallAnswer<T>>, outcome: AgentCallEnd, startedAt: string): Promise<void> {
    try {
      const fromJob = ask.scope?.jobId && o.held ? await o.held(ask.scope.jobId) : [];
      const held = [...fromJob, ...(ask.held ?? [])];
      const scrubbed = JSON.parse(scrubSessionLog(JSON.stringify(dialogueOf(ask, a, startedAt)), held)) as AgentCallDialogue;
      const kept = cappedDialogue(scrubbed, s.maxRecordBytes), json = Buffer.from(JSON.stringify(kept), 'utf8');
      const error = a.error ? maskHeld(a.error, held).slice(0, ERROR_MAX) : undefined;
      o.repo.finish(callId, {
        endedAt: now(), outcome, ...(error ? { error } : {}), ...(a.callee ? { callee: a.callee } : {}),
        ...(a.use ? { use: a.use } : {}), ...(a.usageEvents ? { usageEvents: a.usageEvents } : {}), dialogue: gzipSync(json), dialogueBytes: json.length, truncated: kept.truncated === true,
        searchText: agentCallSearchText(kept, error),
      });
    } catch (e) {
      warn(`hopper: the record of agent call ${callId} (${ask.caller.subsystem}) was not completed: ${message(e)}`);
    }
  }

  return {
    sweep,
    async record<T>(ask: AgentCallAsk, run: (signal: AbortSignal) => Promise<AgentCallAnswer<T>>, signal?: AbortSignal): Promise<T> {
      const s = agentCallSettingsOf(o.settings()), stop = signal ?? new AbortController().signal;
      if (!s.on) return (await run(stop)).value;
      if (o.clock.now().getTime() - lastSweep >= AGENT_CALL_SWEEP_MS) {
        try { sweep(); } catch (e) { warn(`hopper: the agent-call sweep failed: ${message(e)}`); }
      }
      const callId = id(), startedAt = now();
      const deadlineAt = new Date(Date.parse(startedAt) + (ask.timeoutMs ?? AGENT_CALL_DEADLINE_MS) + AGENT_CALL_GRACE_MS).toISOString();
      // Written before the call: a call the hopper's stop cuts off still leaves its record.
      o.repo.start({ id: callId, class: ask.class, caller: ask.caller, callee: ask.callee, scope: ask.scope ?? {}, startedAt, deadlineAt });
      let answer: AgentCallAnswer<T>;
      try {
        answer = await run(stop);
      } catch (e) {
        await complete(callId, ask, s, { error: message(e) }, endOf(e, stop), startedAt);
        throw e;
      }
      await complete(callId, ask, s, answer, answer.outcome ?? (answer.error ? 'error' : 'answered'), startedAt);
      return answer.value;
    },
  };
}
