// Fencing of the text a job reads through the GitHub proxy (issue #3176 parts 5 and 6, design.md "Tool-less fencing"): a
// job reads an issue's or a pull request's comments (`hopper-gh issue comments`), a pull request's reviews (`pr reviews`),
// and an issue's or a pull request's body (`issue view`, `pr view`). With the `fencing` security control on for the job's
// repository or the repository it reads, the tool-less step (`FenceWriter`, no tools, no MCP, no shell, no memory write)
// reads each such text that an account other than the one that acts for the job wrote, and the job is given its summary
// with its provenance in place of the text: the raw text follows only with `fencingRaw`. A step that fails withholds the
// text, and the answer says so. The account that acts for the job is the user's own: its text (the job's own among it) is
// given as it is; a text with no author is fenced. A summary is kept in memory for the text's link and its hash, so the
// same text read again costs no step; an edited text is read again. Each step is recorded as `job.fenced` with the link
// and `op`. Off, the answer is GitHub's as before and no step runs. The setting is read at each read, so a change applies
// with no restart. A title stays as it is. With the prompt filters on for the job's repository or the repository read
// (part 12, src/domain/prompt-filters.ts), each such text is filtered first: the step reads the filtered text, or, with
// fencing off, the job is given the filtered text, after a line that says what the filters took out (`filtered`, the
// filters that took out something). A text the filters alone took something out of is recorded once as `job.fenced`.
import { createHash } from 'node:crypto';
import { FENCED_READS, fencingOn, fencingRawOn, type FencedRead, type FenceProvenance, type FenceWriter } from '../domain/fencing.ts';
import { filterText, promptFilterLine, promptFiltersOn, type PromptFilter } from '../domain/prompt-filters.ts';
import type { UserStore } from '../domain/store.ts'; import { jobCallScope } from '../domain/agent-calls.ts';
import type { Job } from '../domain/types.ts';
import { FENCE_TIMEOUT_MS } from './service.ts';
import { fencedPrompt, fencingPrompt } from './text.ts';

/** What a text is when the step failed, in place of it. */
export const PROXY_READ_WITHHELD = 'Tool-less fencing could not summarize this text, so the hopper withholds it. Read it again later, or ask a person.';

/** At most this many steps run at once for one read, and this many summaries are kept. */
const PARALLEL = 4;
const KEPT_MAX = 500;

/** A read's answer with each text of another account fenced; `repo` is the repository read, `login` the account that acts. */
export type ProxyReadFence = (job: Job, op: FencedRead, repo: string, result: Record<string, unknown>, login: string | undefined) => Promise<Record<string, unknown>>;

export interface ProxyReadFenceOptions {
  store: Pick<UserStore, 'settings' | 'events' | 'tx'>;
  writer: FenceWriter;
  logger: { warn(line: string): void };
  /** Ends a step that runs while the hopper stops. */
  signal?: AbortSignal;
}

interface Text { id?: unknown; author?: unknown; body?: unknown; url?: unknown }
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

export function createProxyReadFence(o: ProxyReadFenceOptions): ProxyReadFence {
  const kept = new Map<string, Kept>();
  const keep = (key: string, k: Kept): void => {
    kept.set(key, k);
    if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value!);
  };
  // The texts the filters alone took something out of, recorded once each (part 12).
  const noted = new Set<string>();
  const note = (key: string): boolean => {
    if (noted.has(key)) return false;
    noted.add(key);
    if (noted.size > KEPT_MAX) noted.delete(noted.values().next().value!);
    return true;
  };

  return async (job, op, repo, result, login) => {
    const controls = o.store.settings.getSecurityControls();
    const jobRepo = job.source?.repo;
    const fencing = fencingOn(controls, jobRepo) || fencingOn(controls, repo);
    const filters = promptFiltersOn(controls, jobRepo) || promptFiltersOn(controls, repo);
    if (!fencing && !filters) return result;
    const raw = fencingRawOn(controls, jobRepo) || fencingRawOn(controls, repo);
    const source = FENCED_READS[op];
    // A comment's link is kept as `comment` (part 5); a body's or a review's as `link`.
    const record = (link: string, data: Record<string, unknown>) => o.store.tx(() => o.store.events.append({ type: 'job.fenced', jobId: job.id, data: { op, ...(op === 'issue.comments' ? { comment: link } : { link }), ...data } }));
    const fenceOne = async <T extends Text>(t: T): Promise<T | (T & { body: string; fenced?: true | 'withheld'; filtered?: PromptFilter[] })> => {
      const read = typeof t.body === 'string' ? t.body : '';
      if (same(t.author, login) || read.trim() === '') return t;
      const url = typeof t.url === 'string' ? t.url : `${repo} ${source} ${String(t.id)}`;
      // The prompt filters (part 12) run first; with fencing off, the filtered text is what the job is given.
      const f = filters ? filterText(read) : undefined;
      const hits = f?.hits ?? [];
      const body = f?.text ?? read;
      const line = hits.length ? `${promptFilterLine(hits)}\n` : '';
      const marks = hits.length ? { filtered: hits } : {};
      if (!fencing) {
        if (!hits.length) return t;
        if (note(`${url}\0${hashOf(read)}`)) record(url, { filtered: hits });
        return { ...t, body: `${line}${body}`, ...marks };
      }
      const key = `${url}\0${hashOf(body)}`;
      let k = kept.get(key);
      if (!k) {
        const signal = AbortSignal.any([...(o.signal ? [o.signal] : []), AbortSignal.timeout(FENCE_TIMEOUT_MS)]);
        const answer = await o.writer(fencingPrompt(body.trim()), signal, { subsystem: 'fencing:proxy-read', scope: jobCallScope(job) }).catch((e: unknown) => ({ error: (e as Error).message }));
        if ('error' in answer) {
          const error = answer.error.slice(0, 300);
          record(url, { error });
          o.logger.warn(`hopper: tool-less fencing of a ${source} job ${job.id} read failed: ${error}`);
          return { ...t, body: PROXY_READ_WITHHELD, fenced: 'withheld' };
        }
        k = { summary: answer.summary, flags: answer.flags };
        keep(key, k);
        record(url, { source, trust: 'none', raw, flags: answer.flags.length, ...(answer.model ? { model: answer.model } : {}), ...marks });
      }
      const provenance: FenceProvenance = { source, trust: 'none', id: url };
      return { ...t, body: `${line}${fencedPrompt({ summary: k.summary, flags: k.flags, provenance, part: { untrusted: body, rest: '' }, raw }).trimEnd()}`, fenced: true, ...marks };
    };
    if (op === 'issue.view' || op === 'pr.view') return fenceOne(result);
    const list = op === 'issue.comments' ? 'comments' : 'reviews';
    const items = result[list];
    if (!Array.isArray(items)) return result;
    return { ...result, [list]: await eachLimited(items as Text[], PARALLEL, fenceOne) };
  };
}
