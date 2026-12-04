// Fencing of the comments a job reads through the GitHub proxy (issue #3176 part 5, design.md "Tool-less fencing"): a job
// reads an issue's or a pull request's comments with `hopper-gh issue comments`. With the `fencing` security control on for
// the job's repository or the repository it reads, the tool-less step (`FenceWriter`, no tools, no MCP, no shell, no memory
// write) reads each comment that an account other than the one that acts for the job wrote, and the job is given its
// summary with its provenance in place of the body: the raw body follows only with `fencingRaw`. A step that fails
// withholds the body, and the comment says so. The account that acts for the job is the user's own: its comments (the
// job's own among them) are given as they are. A summary is kept in memory for the comment's link and its body's hash, so
// the same comment read again costs no step; an edited comment is read again. Each step is recorded as `job.fenced` with
// the comment's link and `op`. Off, the answer is GitHub's as before and no step runs. The setting is read at each read,
// so a change applies with no restart.
import { createHash } from 'node:crypto';
import { fencingOn, fencingRawOn, type FenceProvenance, type FenceWriter } from '../domain/fencing.ts';
import type { UserStore } from '../domain/store.ts';
import type { Job } from '../domain/types.ts';
import { FENCE_TIMEOUT_MS } from './service.ts';
import { fencedPrompt, fencingPrompt } from './text.ts';

/** What a comment's body is when the step failed, in place of its text. */
export const PROXY_COMMENT_WITHHELD = 'Tool-less fencing could not summarize this comment, so the hopper withholds its text. Read it again later, or ask a person.';

/** The provenance's source of a comment read through the proxy. */
export const PROXY_COMMENT_SOURCE = 'github comment';

/** At most this many steps run at once for one read, and this many summaries are kept. */
const PARALLEL = 4;
const KEPT_MAX = 500;

/** An `issue.comments` answer with each comment of another account fenced; `repo` is the repository read, `login` the account that acts. */
export type ProxyCommentFence = (job: Job, repo: string, result: Record<string, unknown>, login: string | undefined) => Promise<Record<string, unknown>>;

export interface ProxyCommentFenceOptions {
  store: Pick<UserStore, 'settings' | 'events' | 'tx'>;
  writer: FenceWriter;
  logger: { warn(line: string): void };
  /** Ends a step that runs while the hopper stops. */
  signal?: AbortSignal;
}

interface ReadComment { id?: unknown; author?: unknown; body?: unknown; url?: unknown }
interface Kept { summary: string; flags: string[] }

const same = (a: unknown, b: string | undefined): boolean => typeof a === 'string' && b !== undefined && a.toLowerCase() === b.toLowerCase();
const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);

/** Runs `fn` on each item, at most `n` at once, in order. */
async function eachLimited<T, R>(items: readonly T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!); }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

export function createProxyCommentFence(o: ProxyCommentFenceOptions): ProxyCommentFence {
  const kept = new Map<string, Kept>();
  const keep = (key: string, k: Kept): void => {
    kept.set(key, k);
    if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value!);
  };
  const record = (jobId: string, data: Record<string, unknown>) => o.store.tx(() => o.store.events.append({ type: 'job.fenced', jobId, data: { op: 'issue.comments', ...data } }));

  return async (job, repo, result, login) => {
    const controls = o.store.settings.getSecurityControls();
    const jobRepo = job.source?.repo;
    const comments = result.comments;
    if (!Array.isArray(comments) || !(fencingOn(controls, jobRepo) || fencingOn(controls, repo))) return result;
    const raw = fencingRawOn(controls, jobRepo) || fencingRawOn(controls, repo);
    const fenceOne = async (c: ReadComment): Promise<unknown> => {
      const body = typeof c.body === 'string' ? c.body : '';
      if (same(c.author, login) || body.trim() === '') return c;
      const url = typeof c.url === 'string' ? c.url : `${repo} comment ${String(c.id)}`;
      const key = `${url}\0${hashOf(body)}`;
      let k = kept.get(key);
      if (!k) {
        const signal = AbortSignal.any([...(o.signal ? [o.signal] : []), AbortSignal.timeout(FENCE_TIMEOUT_MS)]);
        const answer = await o.writer(fencingPrompt(body.trim()), signal).catch((e: unknown) => ({ error: (e as Error).message }));
        if ('error' in answer) {
          const error = answer.error.slice(0, 300);
          record(job.id, { comment: url, error });
          o.logger.warn(`hopper: tool-less fencing of a comment job ${job.id} read failed: ${error}`);
          return { ...c, body: PROXY_COMMENT_WITHHELD, fenced: 'withheld' };
        }
        k = { summary: answer.summary, flags: answer.flags };
        keep(key, k);
        record(job.id, { comment: url, source: PROXY_COMMENT_SOURCE, trust: 'none', raw, flags: answer.flags.length, ...(answer.model ? { model: answer.model } : {}) });
      }
      const provenance: FenceProvenance = { source: PROXY_COMMENT_SOURCE, trust: 'none', id: url };
      return { ...c, body: fencedPrompt({ summary: k.summary, flags: k.flags, provenance, part: { untrusted: body, rest: '' }, raw }).trimEnd(), fenced: true };
    };
    return { ...result, comments: await eachLimited(comments as ReadComment[], PARALLEL, fenceOne) };
  };
}
