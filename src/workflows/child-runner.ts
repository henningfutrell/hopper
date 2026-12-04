// The `child-issue` stage runner (issue #3217 part 2, design.md "Workflows: pipeline and judge-and-verify"): a workflow
// stage done as a required child issue on one of the user's job repositories, filed with the connection of the person who
// began the instance, the job sources' label and that account as assignee, so Intake lists it as a request card (#1510's
// routing). Its note says the hopper filed it for a workflow, so it is never of a trusted origin: a person approves it.
// The stage key is its fan-out key (#1909): `workflow.child_sending` is recorded before the call and `workflow.child_filed`
// after it, and the text ends with the stage key as its post key, so a try again, a restart or another host files nothing
// twice — a send with no answer recorded is looked for on GitHub first. The stage ends when the child's job ends; a
// compensation cancels the job that has not ended and takes the label off the child, so no job starts of it.
import { postKeySince, withPostKey } from '../domain/post-key.ts';
import type { DomainEvent, Job } from '../domain/types.ts';
import { TERMINAL_STATUSES } from '../domain/types.ts';
import type { EventLog } from '../domain/store.ts';
import type { StageProgress, StageRun, WorkflowStageRunner } from '../domain/workflows.ts';
import { ROUTE_LABEL } from '../github-proxy/policy.ts';
import { maskGitHubTokens } from '../secrets/mask.ts';
import type { ChildIssueGitHub } from '../github-proxy/child-issues.ts';
import { verdictOf } from './job-runner.ts';
import { STAGE_CHECK_MS } from './saga.ts';

/** The name stages give to be done as a required child issue. */
export const CHILD_STAGE_RUNNER = 'child-issue';
/** How long before a child no job took yet (a request card a person has not approved) is read on GitHub again. */
export const CARD_CHECK_MS = 5 * 60_000;
/** The most characters of a child's title. */
const TITLE_MOST = 256;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export interface ChildStageRunnerOptions {
  /**
   * The connection that acts for `repo` and its login, and whether `repo` is one of the user's job repositories (only
   * there does a job source list the child); or why there is none (a fault: the stage is asked again later).
   */
  github(repo: string): { api: ChildIssueGitHub; login: string; isJobRepository: boolean } | { problem: string };
  events: Pick<EventLog, 'append' | 'between'>;
  /** The newest job of the item `key` (an issue's URL). */
  job(key: string): Job | undefined;
  /** Cancels a job that has not ended (a compensation). */
  cancel(jobId: string, reason: string): void;
  /** How long before a child whose job is at work is looked at again; default STAGE_CHECK_MS. */
  checkInMs?: number;
  /** How long before a child no job took yet is read on GitHub again; default CARD_CHECK_MS. */
  cardCheckMs?: number;
}

/** The note under a child's text: after its rule, the mark FILED_BY_JOB reads (src/domain/intake-origin.ts). */
export const childNote = (r: Pick<StageRun, 'workflow' | 'stage' | 'instance'>): string =>
  `\n\n---\nFiled through hopper for workflow \`${r.workflow.name}\` (version \`${r.workflow.version}\`, stage \`${r.stage.name}\`, instance \`${r.instance.id}\`). Routed by the hopper: Intake lists it as a request card, and a person approves it before a job takes it.`;

type Filed = { repo: string; number: number; url: string };

const filedOf = (e: DomainEvent | undefined): Filed | undefined => (e ? { repo: String(e.data.repo), number: Number(e.data.number), url: String(e.data.url) } : undefined);

export function childStageRunner(o: ChildStageRunnerOptions): WorkflowStageRunner {
  const checkInMs = o.checkInMs ?? STAGE_CHECK_MS, cardCheckMs = o.cardCheckMs ?? CARD_CHECK_MS;
  /** The stage's records since its instance began: when its send began, and the child it filed. */
  const recordsOf = (r: StageRun): { sending?: DomainEvent; filed?: Filed } => {
    const mine = o.events.between(['workflow.child_sending', 'workflow.child_filed'], r.instance.createdAt ?? new Date(0).toISOString()).filter((e) => e.data.key === r.key);
    const sending = mine.find((e) => e.type === 'workflow.child_sending'), filed = filedOf(mine.find((e) => e.type === 'workflow.child_filed'));
    return { ...(sending ? { sending } : {}), ...(filed ? { filed } : {}) };
  };

  async function file(r: StageRun, sending: DomainEvent | undefined): Promise<StageProgress> {
    const { repo, title, body } = r.input;
    if (r.input.workers !== undefined) return { state: 'failed', error: 'a judge stage cannot be a child issue: the workers\' results are not posted to GitHub' };
    if (!r.instance.by) return { state: 'failed', error: 'no person began the instance: a stage\'s child issue is filed as theirs' };
    if (typeof repo !== 'string' || !REPO.test(repo)) return { state: 'failed', error: 'the stage\'s input names no repository (repo: owner/name)' };
    if (typeof body !== 'string' || body.trim() === '') return { state: 'failed', error: 'the stage\'s input has no body' };
    const named = typeof title === 'string' && title.trim() !== '' ? title.trim() : r.stage.name;
    const gh = o.github(repo);
    if ('problem' in gh) throw new Error(gh.problem);
    if (!gh.isJobRepository) return { state: 'failed', error: `${repo} is not one of the job repositories: no job source would list its child` };
    // Sent before with no answer recorded (a hopper stopped meanwhile): what GitHub made then is looked for first.
    const found = sending ? await gh.api.find(repo, r.key, postKeySince(sending.at), gh.login) : undefined;
    if (!sending) o.events.append({ type: 'workflow.child_sending', data: { id: r.instance.id, key: r.key, repo } });
    const made = found ?? await gh.api.file(repo, {
      title: maskGitHubTokens(named).slice(0, TITLE_MOST), body: withPostKey(`${maskGitHubTokens(body.trim())}${childNote(r)}`, r.key),
      labels: [ROUTE_LABEL], assignees: [gh.login],
    });
    const unassigned = 'unassigned' in made ? made.unassigned : undefined;
    o.events.append({ type: 'workflow.child_filed', data: {
      id: r.instance.id, key: r.key, repo, number: made.number, url: made.url, ...(found ? { found: true } : {}), ...(unassigned ? { unassigned } : {}),
    } });
    return { state: 'running', checkInMs: cardCheckMs };
  }

  async function progressOf(c: Filed): Promise<StageProgress> {
    const job = o.job(c.url);
    const child = { repo: c.repo, number: c.number, url: c.url };
    if (job && TERMINAL_STATUSES.includes(job.status)) {
      if (job.status !== 'finished') return { state: 'failed', error: `the job ${job.id} of its child ${c.url} ended ${job.status}${job.error ? `: ${job.error}` : ''}` };
      return { state: 'ended', result: { ...child, jobId: job.id, result: job.result ?? null, ...verdictOf(job.result) } };
    }
    if (job) return { state: 'running', checkInMs };
    // No job yet: a request card. Closed with none (declined, or closed by a person), no job will take it.
    const gh = o.github(c.repo);
    if ('problem' in gh) throw new Error(gh.problem);
    const read = await gh.api.read(c.repo, c.number);
    if (read.state === 'closed') return { state: 'failed', error: `its child ${c.url} was closed with no job${read.stateReason ? ` (${read.stateReason})` : ''}` };
    return { state: 'running', checkInMs: cardCheckMs };
  }

  return {
    runner: CHILD_STAGE_RUNNER,
    async advance(r) {
      const { sending, filed } = recordsOf(r);
      return filed ? progressOf(filed) : file(r, sending);
    },
    async cancel(r) {
      const { sending, filed: kept } = recordsOf(r);
      // A send with no answer recorded may have filed it: it is looked for, as a try again would.
      const lost = async (): Promise<Filed | undefined> => {
        const repo = sending?.data.repo;
        const gh = typeof repo === 'string' ? o.github(repo) : undefined;
        if (!sending || !gh || 'problem' in gh) return undefined;
        const f = await gh.api.find(String(repo), r.key, postKeySince(sending.at), gh.login);
        return f && { repo: String(repo), ...f };
      };
      const filed = kept ?? await lost();
      if (!filed) return;
      const job = o.job(filed.url);
      if (job && !TERMINAL_STATUSES.includes(job.status)) o.cancel(job.id, `its workflow ${r.workflow.name} compensated`);
      // A child whose job finished keeps its label: its work is done, and a person sees it as such.
      if (job?.status === 'finished') return;
      const gh = o.github(filed.repo);
      if ('problem' in gh) throw new Error(gh.problem);
      await gh.api.unlabel(filed.repo, filed.number, ROUTE_LABEL);
      o.events.append({ type: 'workflow.child_released', data: { id: r.instance.id, key: r.key, repo: filed.repo, number: filed.number, url: filed.url, ...(job ? { jobId: job.id } : {}) } });
    },
  };
}
