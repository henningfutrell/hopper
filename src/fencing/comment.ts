// Fencing of a comment that ends a job's own wait (issue #3176 part 4, design.md "Tool-less fencing"): a trusted account's
// comment on the job's issue or pull request ends its own wait (issue #2159), and the job is told the comment. With the
// `fencing` security control on for the job's repository, the tool-less step (`FenceWriter`, no tools, no MCP, no shell, no
// memory write) reads the comment first, and the job is told its summary with its provenance — the job source kind, the
// commenter's trust level (`owner` for the user's own account, else `trusted`) and the comment's link —; the raw comment
// follows only with `fencingRaw`. A step that fails withholds the text: the job is told only that a trusted account
// commented, and where. Each step is recorded as `job.fenced` with the comment's link. Off, the job is told the comment as
// before and no step runs. The setting is read at each wake, so a change applies with no restart. With the prompt filters
// on (part 12, src/domain/prompt-filters.ts), the comment is filtered first: the step reads the filtered text, or, with
// fencing off, the job is told the filtered comment, after a line that says what the filters took out.
import { commentBlock, commentWakeHead, commentWakeNote, COMMENT_WAKE_TAIL } from '../domain/comment-wake.ts';
import { fencingOn, fencingRawOn, type FenceAnswer, type FenceProvenance, type FenceWriter } from '../domain/fencing.ts';
import { filterText, promptFilterLine, promptFiltersOn } from '../domain/prompt-filters.ts';
import type { UserStore } from '../domain/store.ts'; import { jobCallScope } from '../domain/agent-calls.ts';
import type { ThreadComment } from '../domain/thread-ask.ts';
import type { Job, JobWait } from '../domain/types.ts';
import { FENCE_TIMEOUT_MS } from './service.ts';
import { fencedPrompt, fencingPrompt } from './text.ts';

/** What the job is told when the step failed, in place of the comment's text. */
export const COMMENT_WITHHELD = 'Tool-less fencing could not summarize the comment, so the hopper withholds its text. Decide from your work whether your wait still holds, or ask a person.';

/** The note a job is told when a comment ends its own wait. */
export type CommentNote = (job: Job, wait: Pick<JobWait, 'for'> | undefined, comment: ThreadComment) => Promise<string>;

export interface CommentNotesOptions {
  store: Pick<UserStore, 'settings' | 'events' | 'tx'>;
  writer: FenceWriter;
  logger: { warn(line: string): void };
  /** Ends a step that runs while the hopper stops. */
  signal?: AbortSignal;
}

const same = (a: string, b: string | undefined): boolean => b !== undefined && a.toLowerCase() === b.toLowerCase();

export function createCommentNotes(o: CommentNotesOptions): CommentNote {
  const record = (jobId: string, data: Record<string, unknown>) => o.store.tx(() => o.store.events.append({ type: 'job.fenced', jobId, data }));

  return async (job, wait, comment) => {
    const controls = o.store.settings.getSecurityControls();
    const repo = job.source?.repo;
    // The prompt filters (part 12) run first; with fencing off, the filtered comment is what the job is told.
    const filtered = promptFiltersOn(controls, repo) ? filterText(comment.body) : undefined;
    const hits = filtered?.hits ?? [];
    const read: ThreadComment = filtered ? { ...comment, body: filtered.text } : comment;
    const filterLine = hits.length ? [promptFilterLine(hits)] : [];
    if (!fencingOn(controls, repo)) {
      if (!filtered) return commentWakeNote(wait, comment);
      if (hits.length) record(job.id, { comment: comment.url, filtered: hits });
      return [commentWakeHead(wait, comment), ...filterLine, commentBlock(read), COMMENT_WAKE_TAIL].join('\n');
    }
    const signal = AbortSignal.any([...(o.signal ? [o.signal] : []), AbortSignal.timeout(FENCE_TIMEOUT_MS)]);
    const answer: FenceAnswer = await o.writer(fencingPrompt(read.body.trim()), signal, { subsystem: 'fencing:comment', scope: jobCallScope(job) }).catch((e: unknown) => ({ error: (e as Error).message }));
    if ('error' in answer) {
      const error = answer.error.slice(0, 300);
      record(job.id, { comment: comment.url, error });
      o.logger.warn(`hopper: tool-less fencing of a comment on job ${job.id} failed: ${error}`);
      return [commentWakeHead(wait, comment), COMMENT_WITHHELD, COMMENT_WAKE_TAIL].join('\n');
    }
    const raw = fencingRawOn(controls, repo);
    const provenance: FenceProvenance = { source: job.source?.kind ?? 'unknown', trust: same(comment.author, job.source?.assignee) ? 'owner' : 'trusted', id: comment.url };
    record(job.id, { comment: comment.url, source: provenance.source, trust: provenance.trust, raw, flags: answer.flags.length, ...(answer.model ? { model: answer.model } : {}), ...(hits.length ? { filtered: hits } : {}) });
    const fenced = fencedPrompt({ summary: answer.summary, flags: answer.flags, provenance, part: { untrusted: commentBlock(read), rest: COMMENT_WAKE_TAIL }, raw });
    return [commentWakeHead(wait, comment), ...filterLine, fenced].join('\n');
  };
}
