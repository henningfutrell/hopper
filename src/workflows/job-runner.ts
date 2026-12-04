// The `job` stage runner (issue #3178 part 2, design.md "Workflows: pipeline and judge-and-verify"): a workflow stage done
// as a direct job (issue #901) of the person who began the instance, kept under the stage key. The first ask submits it;
// each ask after reads its job. A key that has a direct job submits nothing, so a restart, a try again or another host
// never makes a second job. The job's title and brief name the workflow and the version its stage ran in. A judge stage's
// job ends its report with a verdict line, which the runner reads into the stage's result.
import type { DirectJobView } from '../domain/direct-jobs.ts';
import type { StageProgress, StageRun, WorkflowStageRunner } from '../domain/workflows.ts';
import { TERMINAL_STATUSES } from '../domain/types.ts';
import type { DirectJobs } from '../direct-jobs/index.ts';
import { STAGE_CHECK_MS } from './saga.ts';

/** The name stages give to be done as a job. */
export const JOB_STAGE_RUNNER = 'job';
/** The line a judge stage's job ends its report with: the word after it is its verdict, the rest its note. */
export const VERDICT_LINE = 'HOPPER_VERDICT';
/** The most characters of workflow context the brief of a stage's job carries. */
const CONTEXT_MOST = 20_000;
/** The stage input the runner reads itself; the rest goes to the job as the workflow context. */
const OWN = ['title', 'brief', 'labels', 'repo', 'executor', 'priority'];

export interface JobStageRunnerOptions {
  directJobs: Pick<DirectJobs, 'get' | 'submit'>;
  /** Cancels a job that has not ended (a compensation). */
  cancel(jobId: string, reason: string): void;
  /** How long before the job of a stage still at work is looked at again; default STAGE_CHECK_MS. */
  checkInMs?: number;
}

const strings = (v: unknown): string[] | undefined => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v as string[] : undefined);

function contextOf(r: StageRun): string {
  const rest = Object.fromEntries(Object.entries(r.input).filter(([k]) => !OWN.includes(k)));
  const text = JSON.stringify(rest, null, 2);
  return text.length > CONTEXT_MOST ? `${text.slice(0, CONTEXT_MOST)}\n… (cut: the context is longer than ${CONTEXT_MOST} characters)` : text;
}

function briefOf(r: StageRun, brief: string): string {
  const judge = r.input.workers !== undefined;
  return [
    brief,
    '',
    '[hopper workflow stage]',
    `workflow: ${r.workflow.name} · version: ${r.workflow.version} · instance: ${r.instance.key} · stage: ${r.stage.name}`,
    judge
      ? 'role: the judge. Read the workers\' results below, then end your report with one line: HOPPER_VERDICT accept, HOPPER_VERDICT reject or HOPPER_VERDICT again (another round), then a short note on the same line.'
      : 'role: a stage of the workflow. Your report is the stage\'s result: the next stage reads it.',
    'workflow context (JSON: the begin\'s input, the previous stage\'s result, or the workers\' results and the verdicts before):',
    contextOf(r),
  ].join('\n');
}

/** The verdict a judge's job gave: a `verdict` field of its result, else the last verdict line in its text. */
export function verdictOf(result: unknown): { verdict: string; note?: string } | undefined {
  if (typeof result !== 'object' || result === null) return undefined;
  const fields = result as Record<string, unknown>;
  if (typeof fields.verdict === 'string') return { verdict: fields.verdict, ...(typeof fields.note === 'string' ? { note: fields.note } : {}) };
  let found: { verdict: string; note?: string } | undefined;
  for (const v of Object.values(fields)) {
    if (typeof v !== 'string') continue;
    for (const m of v.matchAll(new RegExp(`^\\s*${VERDICT_LINE}:?\\s+(accept|reject|again)\\b[\\s:—-]*(.*)$`, 'gm'))) {
      found = { verdict: m[1]!, ...(m[2]!.trim() ? { note: m[2]!.trim() } : {}) };
    }
  }
  return found;
}

function progressOf(d: DirectJobView, checkInMs: number): StageProgress {
  const job = d.job;
  if (!job || !TERMINAL_STATUSES.includes(job.status)) return { state: 'running', checkInMs };
  if (job.status !== 'finished') return { state: 'failed', error: `its job ${job.id} ended ${job.status}${job.error ? `: ${job.error}` : ''}` };
  return { state: 'ended', result: { jobId: job.id, result: job.result ?? null, ...verdictOf(job.result) } };
}

export function jobStageRunner(o: JobStageRunnerOptions): WorkflowStageRunner {
  const checkInMs = o.checkInMs ?? STAGE_CHECK_MS;
  return {
    runner: JOB_STAGE_RUNNER,
    async advance(r) {
      const kept = o.directJobs.get(r.key);
      if (kept) return progressOf(kept, checkInMs);
      const by = r.instance.by;
      if (!by) return { state: 'failed', error: 'no person began the instance: the job of a stage is submitted as theirs' };
      const { input } = r;
      if (typeof input.brief !== 'string' || input.brief.trim() === '') return { state: 'failed', error: 'the stage\'s input has no brief' };
      const title = `${typeof input.title === 'string' && input.title.trim() ? input.title.trim() : r.stage.name} (workflow ${r.workflow.name} ${r.workflow.version})`;
      const { directJob } = o.directJobs.submit({
        title, brief: briefOf(r, input.brief), labels: strings(input.labels) ?? [], authorizations: [],
        ...(typeof input.repo === 'string' ? { repo: input.repo } : {}),
        ...(typeof input.executor === 'string' ? { executor: input.executor } : {}),
        ...(typeof input.priority === 'number' ? { priority: input.priority } : {}),
      }, by, r.key);
      return progressOf(directJob, checkInMs);
    },
    async cancel(r) {
      const job = o.directJobs.get(r.key)?.job;
      if (job && !TERMINAL_STATUSES.includes(job.status)) o.cancel(job.id, `its workflow ${r.workflow.name} compensated`);
    },
  };
}
