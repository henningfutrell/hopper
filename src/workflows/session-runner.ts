// The `session-send` stage runner (issue #3217, design.md "Workflows: pipeline and judge-and-verify"): a workflow stage
// whose work is one session message (session_send, issue #3178 part 4) to a job, sent by the hopper itself as the person
// who began the instance. The stage key is the message's key: the same sender and key to the same job append nothing
// again, so a try again, a restart or another host sends nothing twice. The stage ends at once, with what the send said.
import { MAX_NOTE_CHARS, type SessionSendAsk, type SessionSender } from '../domain/types.ts';
import type { StageProgress, WorkflowStageRunner } from '../domain/workflows.ts';

/** The name stages give to be done as a session message. */
export const SESSION_STAGE_RUNNER = 'session-send';

/** What a send answers, or why it was refused for good (off, no such job, an ended or superseded target). */
export type StageSent = { message: { id: string }; replayed: boolean; generation: number; woken?: boolean; notWoken?: string } | { refused: string };

export interface SessionStageRunnerOptions {
  /** session_send for the user; a refusal is answered, not thrown. */
  send(ask: SessionSendAsk, sender: SessionSender): StageSent;
}

export function sessionStageRunner(o: SessionStageRunnerOptions): WorkflowStageRunner {
  return {
    runner: SESSION_STAGE_RUNNER,
    advance(r): Promise<StageProgress> {
      const by = r.instance.by;
      if (!by) return Promise.resolve({ state: 'failed', error: 'no person began the instance: a stage\'s message is sent as theirs' });
      const { to, text, wake, generation } = r.input;
      if (typeof to !== 'string' || to === '') return Promise.resolve({ state: 'failed', error: 'the stage\'s input has no job to send to (to)' });
      if (typeof text !== 'string' || text.trim() === '' || text.length > MAX_NOTE_CHARS) return Promise.resolve({ state: 'failed', error: `the stage's text is empty or longer than ${MAX_NOTE_CHARS} characters` });
      const sent = o.send({ to, key: r.key, text: text.trim(), ...(wake === true ? { wake } : {}), ...(typeof generation === 'number' ? { generation } : {}) }, { by: by.person, via: by.via });
      if ('refused' in sent) return Promise.resolve({ state: 'failed', error: `the message to job ${to}: ${sent.refused}` });
      return Promise.resolve({ state: 'ended', result: {
        to, messageId: sent.message.id, generation: sent.generation, replayed: sent.replayed,
        ...(sent.woken !== undefined ? { woken: sent.woken } : {}), ...(sent.notWoken !== undefined ? { notWoken: sent.notWoken } : {}),
      } });
    },
  };
}
