// Tool-less fencing (issue #3176 part 2, design.md "Tool-less fencing"): with the `fencing` security control on, a job of a
// job source does not start on its raw untrusted text. A tool-less step — a model turn with no tools, no MCP, no shell and
// no memory write — first reads that text and writes a neutral summary, and the job's agent is given the summary with its
// provenance in place of the raw block; with `fencingRaw` on, the raw block too. The fence is kept on the job with the
// hash of the prompt it fenced, so a new text (a run again, an approved edit) is fenced again. Off, nothing here holds a
// job or changes a prompt. The prompt filters (part 9, src/domain/prompt-filters.ts) use the same hold and the same fence:
// with them on, the untrusted text is filtered first, and with fencing off the filtered text is the job's prompt. Pure but
// for the hash.
import { createHash } from 'node:crypto';
import { promptFiltersOn, type PromptFilter } from './prompt-filters.ts';
import { effectiveSecurityControls, type SecurityControlsSettings } from './security-controls.ts';
import type { TrustLevel } from './trust-stamp.ts';
import type { Job } from './types.ts';

/** Where the fenced text came from: its job source kind, the job's trust level when its stamp verified, and the item's key. */
export interface FenceProvenance { source: string; trust: TrustLevel | 'none'; id: string }

/**
 * A job's fence: the step's result for the prompt whose hash is `of`. `prompt`: what the job's agent is given in place of
 * its raw prompt. With neither `prompt` nor `error`, the prompt held no untrusted text and is given as it is.
 */
export interface Fence {
  of: string;
  at: string;
  prompt?: string;
  provenance?: FenceProvenance;
  /** The model that wrote the summary, when the CLI said it. */
  model?: string;
  /** The raw block was offered beside the summary (`fencingRaw`). */
  raw?: boolean;
  /** How many things the step left out of the summary and named instead. */
  flags?: number;
  /**
   * The prompt filters (part 9, src/domain/prompt-filters.ts) ran on the untrusted text: those that took something out of
   * it (none: an empty list). Absent: they did not run.
   */
  filtered?: PromptFilter[];
  /** The gateway plugins (issue #3231 part 4) that took a line out of the untrusted text after the filters. Absent: none did. */
  gateways?: string[];
  /** Only the prompt filters ran, not the tool-less step: `prompt` is the filtered text, with no summary. */
  filtersOnly?: true;
  /** The step failed: why, and how many times in a row for this prompt. */
  error?: string;
  tries?: number;
}

/** What the tool-less step answers: the summary and what it left out, or why it could not. */
export type FenceAnswer = { summary: string; flags: string[]; model?: string } | { error: string };

/**
 * The tool-less step: the prompt in, the answer out. The `claude` CLI in print mode by default; a double in tests. `site`: the
 * caller and the job the call is for, for its agent-call record (issue #3319).
 */
export type FenceWriter = (prompt: string, signal: AbortSignal, site?: import('./agent-calls.ts').AgentCallSite) => Promise<FenceAnswer>;

/** The GitHub proxy reads whose text is fenced (issue #3176 parts 5 and 6, src/fencing/proxy-reads.ts), and the provenance's source of each. */
export const FENCED_READS = { 'issue.comments': 'github comment', 'pr.reviews': 'github review', 'issue.view': 'github issue', 'pr.view': 'github pull request' } as const;
export type FencedRead = keyof typeof FENCED_READS;
export const isFencedRead = (op: string): op is FencedRead => Object.hasOwn(FENCED_READS, op);

/** A failed step is tried again after this long, at most MAX_FENCE_TRIES times in all for one prompt. */
export const FENCE_RETRY_MS = 10 * 60_000;
export const MAX_FENCE_TRIES = 3;

/** Why fencing holds a job. */
export const FENCE_PENDING = 'tool-less fencing summarizes its untrusted text: held — it starts once the summary is made; a person can cancel it';
export const FENCE_RETRYING = 'tool-less fencing failed, and is tried again soon: held';
export const FENCE_FAILED = 'tool-less fencing failed: held — turn fencing off for its repository, or cancel it';
export const FILTER_PENDING = 'the prompt filters read its untrusted text: held — it starts once they did';

/** The hash a fence names its prompt by. */
export const fenceKeyOf = (prompt: string): string => createHash('sha256').update(prompt).digest('hex').slice(0, 32);

const promptOf = (job: Pick<Job, 'spec'>): string | undefined => (typeof job.spec.payload.prompt === 'string' ? job.spec.payload.prompt : undefined);

/**
 * Whether fencing applies to work of `repo`: on for it, its org or all the user's work — or for any machine, as the job's
 * machine is not known before it starts. The job is then fenced wherever it runs.
 */
export function fencingOn(s: SecurityControlsSettings, repo: string | undefined): boolean {
  if (effectiveSecurityControls(s, { repo }).fencing.on) return true;
  return Object.keys(s.machines).some((machine) => effectiveSecurityControls(s, { repo, machine }).fencing.on);
}

/** Whether the raw block is offered beside the summary for work of `repo`. */
export const fencingRawOn = (s: SecurityControlsSettings, repo: string | undefined): boolean => effectiveSecurityControls(s, { repo }).fencingRaw.on;

/** The job's fence of its prompt as it is now; undefined when it has none, or one of another text. */
export function currentFence(job: Pick<Job, 'spec' | 'fence'>): Fence | undefined {
  const prompt = promptOf(job);
  return prompt !== undefined && job.fence?.of === fenceKeyOf(prompt) ? job.fence : undefined;
}

type Fenceable = Pick<Job, 'spec' | 'source' | 'fence' | 'pendingAnswer' | 'originPending' | 'textChange'>;

/**
 * A waiting job fencing or the prompt filters (part 9) gate: from a job source, with a prompt, not resuming a session that
 * read its text already. The filters' result is kept as the job's fence too: one pass makes both, the filters first.
 */
const gated = (s: SecurityControlsSettings, job: Fenceable): boolean =>
  job.source !== undefined && job.pendingAnswer === undefined && promptOf(job) !== undefined && (fencingOn(s, job.source.repo) || promptFiltersOn(s, job.source.repo));

/**
 * The job's fence of its prompt as it is now, when it covers the controls on now: one the filters alone made does not cover
 * fencing, and one the step made with untrusted text but without the filters does not cover them. A fence with no
 * untrusted text covers both.
 */
function coveringFence(s: SecurityControlsSettings, job: Fenceable): Fence | undefined {
  const f = currentFence(job);
  const repo = job.source?.repo;
  if (!f || f.error !== undefined) return f?.error !== undefined && !fencingOn(s, repo) ? undefined : f;
  if (f.filtersOnly && fencingOn(s, repo)) return undefined;
  if (f.provenance && f.filtered === undefined && promptFiltersOn(s, repo)) return undefined;
  return f;
}

/** Why fencing or the prompt filters hold a waiting job; undefined: they do not. */
export function fenceHold(s: SecurityControlsSettings, job: Fenceable): string | undefined {
  if (!gated(s, job)) return undefined;
  const f = coveringFence(s, job);
  if (!f) return fencingOn(s, job.source?.repo) ? FENCE_PENDING : FILTER_PENDING;
  if (f.error === undefined) return undefined;
  return (f.tries ?? 1) < MAX_FENCE_TRIES ? `${FENCE_RETRYING}: ${f.error}` : `${FENCE_FAILED}: ${f.error}`;
}

/**
 * Whether the step runs for a waiting job now: fencing holds it, no person must still approve its origin or its text, and it
 * has no fence of this prompt, or a failed one due to be tried again.
 */
export function fenceDue(s: SecurityControlsSettings, job: Fenceable, now: Date): boolean {
  if (job.originPending || job.textChange || !gated(s, job)) return false;
  const f = coveringFence(s, job);
  if (!f) return true;
  if (f.error === undefined) return false;
  return (f.tries ?? 1) < MAX_FENCE_TRIES && now.getTime() - Date.parse(f.at) >= FENCE_RETRY_MS;
}

/** The prompt the job's agent is given: its fenced prompt when it has a fence of its prompt as it is now, else the prompt. */
export function agentPromptOf(job: Pick<Job, 'spec' | 'fence'>, prompt: string): string {
  return currentFence(job)?.prompt ?? prompt;
}
