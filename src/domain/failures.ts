// Failure assessment (issue #509, design.md "Failure assessment"): the assessor's vocabulary. A failed job is
// assessed — its error normalised to a signature, matched to a known cause, and decided: run again (transient),
// grouped into a problem (a shared cause, held or redirected), handed to a person (job-specific), or — a timed-out
// job still at work (issue #630) — continued.
import type { HerdrInstall } from './herdr-install.ts';
import type { KeptWorkView } from './kept-work.ts';
import type { LimitFamily } from './limit-prompts.ts';
import type { ChecksState } from './pull-requests.ts';
import type { StuckCause } from './stuck.ts';
import type { Tldr } from './tldr.ts';

/**
 * A failure's code (issue #3477), for a bot: `code` is its known cause's id (`unknown`: none), `status` an HTTP-like
 * number: 4xx a precondition, the set-up or the job's own work, 5xx the hopper, the machine or the run.
 */
export interface FailureCode { status: number; code: string }

/** What the assessor decides for a failed job. `continue` (issue #630): a timed-out job still at work goes on. */
export const FAILURE_DECISIONS = ['retry', 'hold', 'redirect', 'person', 'continue'] as const;
export type FailureDecision = typeof FAILURE_DECISIONS[number];

/** The kind of a failure's cause: a hiccup, a cause many jobs share, or one of this job's own. */
export const FAILURE_CLASSES = ['transient', 'shared', 'job'] as const;
export type FailureClass = typeof FAILURE_CLASSES[number];

/**
 * What became of a decision. `retried`, `redirected`, `released`: its job ran again (`nextJobId`). `held`: it
 * waits on its problem. `surfaced`: it waits on a person. `not_retried`: running it again was refused (`note`).
 * `superseded` (issue #517): a newer job of its item exists (`nextJobId`) — a person's Run again, or anything
 * else — so nothing is left to do for this one. `item_closed` (issue #529): its item is closed at its source, so
 * nothing waits on it either. `resolved` (issue #551): a person resolved its hand-off without running it again — done
 * by hand, or won't do (`note`).
 */
export const FAILURE_OUTCOMES = ['retried', 'redirected', 'released', 'held', 'surfaced', 'not_retried', 'superseded', 'item_closed', 'resolved'] as const;
export type FailureOutcome = typeof FAILURE_OUTCOMES[number];

/**
 * A run again the assessor will make when due: a retry after its backoff, a redirect now, a release of a held job, a
 * continue now (issue #630) — its own agent session resumes, else its item runs again.
 */
export type PendingRun = 'retry' | 'redirect' | 'release' | 'continue';

/**
 * A timed-out job's liveness (issue #630): what it showed of its progress at its timeout. `outputAt`: when its pane
 * output last changed (absent: not once in its turn). `pushed`: its scratch dir held a branch pushed beyond the default
 * branch. `pullRequest`: a pull request of its own is open, by its source. Absent: not known — its executor or source
 * cannot tell, or could not be asked.
 */
export interface JobLiveness { outputAt?: string; pushed?: boolean; pullRequest?: boolean }

/**
 * What continued a failed job: a person's Continue on its hand-off (issue #551), the assessor's (issue #630) on its
 * record, or a person's Push it on its work not pushed (issue #1010).
 */
export type ContinuedBy = { handoffId: string } | { recordId: string } | { keptWork: true; auto?: true };

/** Where a problem applies: a machine, an executor on it, or (neither) every machine. */
export interface ProblemScope { machineId?: string; executor?: string }

/** What a failed job looked like when it failed. */
export interface FailureEvidence {
  error: string;
  /** The pane or output tail at failure, when its executor gave one. */
  tail?: string;
  /** The job's last progress line. */
  lastProgress?: string;
  machineId?: string;
  executor: string;
  model?: string;
  repo?: string;
  source?: string;
  /** Its run in its chain of retries: 1 = the first. */
  attempt: number;
  /** How long it ran, from its start to its failure. */
  ranMs?: number;
  /** Other items failed with the same signature within the grouping window. */
  sameSignature: number;
  /** A timed-out job's liveness (issue #630). */
  liveness?: JobLiveness;
}

/** One classified failure record. */
export interface FailureRecord {
  id: string;
  jobId: string;
  at: string;
  /** Hash of `normalised`: one per cause. */
  signature: string;
  /** The error text with ids, paths, numbers and times stripped. */
  normalised: string;
  cls: FailureClass;
  causeId?: string;
  causeName?: string;
  decision: FailureDecision;
  reasons: string[];
  summary: string;
  /** False when the decision's automatic action is off in the settings: it waits for a person. */
  auto: boolean;
  evidence: FailureEvidence;
  problemId?: string;
  /** A retry: when it runs again. */
  retryAt?: string;
  /** A run again the assessor makes at `pendingAt`; absent once made or refused. */
  pending?: PendingRun;
  pendingAt?: string;
  outcome?: FailureOutcome;
  outcomeAt?: string;
  note?: string;
  nextJobId?: string;
  /** The hand-off it opened (issue #516): set once, so it is never handed off twice. */
  handoffId?: string;
  /** Jev's step to ask (issue #1608): kept until Jev answered, so a restart asks it again. */
  jev?: JevStep;
}

/** What Jev is asked about a failed job (issue #550), kept on its record until answered (issue #1608). */
export interface JevStep { error: string; attempt: number; ranMs?: number; machineId?: string; /** A done-check miss (issue #637). */ doneCheck?: boolean }

/** A shared cause: the failures of one signature grouped, shown once with the jobs it hit. */
export interface Problem {
  id: string;
  signature: string;
  title: string;
  causeId?: string;
  /** Redirect: a job that may run elsewhere does; hold: it waits. */
  decision: 'hold' | 'redirect';
  scope: ProblemScope;
  status: 'open' | 'resolved';
  openedAt: string;
  updatedAt: string;
  resolvedAt?: string;
  /** `probe` (issue #3348): a probe job it let through finished, so its cause is gone. */
  resolvedBy?: 'user' | 'check' | 'probe';
  /** Flagged by recurrence: no known cause, the same signature on enough jobs. */
  general: boolean;
  /** The failed jobs grouped in it, first first. */
  jobIds: string[];
  /** A check (machine online, disk free) saw the cause present: once it passes, the problem resolves by itself. */
  checkSawCause?: boolean;
  /**
   * Issue #3348: when its cause was last seen — opened, a job joined it, or its check saw the cause. A problem that holds
   * jobs and is not seen again for `stuckAfterMin` is stuck: it lets one probe job through.
   */
  confirmedAt?: string;
  /** Issue #3348: the probe job it lets through now (`jobId`), or the held failure released as one (`recordId`, until its new job is known). */
  probe?: ProblemProbe;
  /** Issue #3348: when the last probe started. */
  probedAt?: string;
  /** Issue #3348: the probes that failed the same way: each doubles the wait before the next one. */
  probes?: number;
  /** Issue #2897: the limit of an account that hit it, as the newest job saw it. It resolves by itself at `resetsAt`. */
  limit?: ProblemLimit;
}

/** A stuck problem's probe (issue #3348): one job that may run where the problem holds jobs, to show whether its cause is gone. */
export interface ProblemProbe { jobId?: string; recordId?: string; at: string }

/** The limit an agent stopped at (issue #2897, `Problem.limit`): the account and lane, the prompt matched, and when the account takes jobs again. */
export interface ProblemLimit {
  family: LimitFamily;
  prompt: string;
  resetsAt: string;
  /** The prompt named `resetsAt`; false: a guess, and a job finds out again then. */
  resetNamed: boolean;
  laneId?: string;
  /** The account as the machine's usage source reads it; absent: not known, the machine's own. */
  account?: string;
}

/** What the decider reads of an open problem. */
export interface ProblemBlock { id: string; title: string; machineId?: string; executor?: string; /** An account at its limit (issue #2897): the hold says so. */ limit?: true; /** A stuck problem's probe job (issue #3348): it does not hold it. */ except?: string[] }

/** What a check reads of a problem's machine: online, its disk, its herdr (issue #741); its agent signed in (issue #3348). */
export type CauseCheck = 'online' | 'disk' | 'herdr' | 'signedIn';

/** A known cause: built in, matched by its text, or named by a person for a signature. */
export interface KnownCause {
  id: string;
  name: string;
  description: string;
  cls: FailureClass;
  decision: FailureDecision;
  /** Where its problem applies: the job's machine, its executor on that machine, or every machine. */
  scope: 'machine' | 'executor' | 'all';
  /** The check that resolves its problem by itself: the machine online, its disk not low, its herdr working (issue #741), its agent signed in (issue #3348). */
  check?: CauseCheck;
  builtin: boolean;
}

/** A cause a person named for a signature, with its default decision. */
export interface NamedCause { signature: string; name: string; description: string; decision: FailureDecision }

export interface FailureSettings {
  /** Retries per job, its chain of runs again. 0: none. */
  maxAttempts: number;
  /** The first retry's wait; each next one `backoffFactor` times longer, at most `backoffMaxSec`. */
  backoffSec: number;
  backoffFactor: number;
  backoffMaxSec: number;
  /** This many items failed with one signature within `groupWindowMin` minutes flag it as a general cause. */
  groupThreshold: number;
  groupWindowMin: number;
  /** Whether each decision acts by itself; off, it waits for a person. */
  auto: { retry: boolean; hold: boolean; redirect: boolean; continue: boolean; push: boolean };
  /** A timed-out job whose pane output changed within this many minutes before its timeout was at work (issue #630). */
  activeWindowMin: number;
  /** Failure records and resolved problems older than this are deleted. */
  retentionDays: number;
  /** Closed hand-offs older than this are deleted; an open one never is. */
  handoffRetentionDays: number;
  /** Whether a job handed off to a person tells the webhooks (`handoff.opened`'s `notify`). */
  handoffNotify: boolean;
  /** Issue #3348: a problem that holds jobs and whose cause is not seen again for this many minutes is stuck, and lets one probe job through. */
  stuckAfterMin: number;
}

export const DEFAULT_FAILURE_SETTINGS: FailureSettings = {
  maxAttempts: 3, backoffSec: 60, backoffFactor: 2, backoffMaxSec: 1800, groupThreshold: 3, groupWindowMin: 60,
  auto: { retry: true, hold: true, redirect: true, continue: true, push: true }, activeWindowMin: 10, retentionDays: 90,
  handoffRetentionDays: 30, handoffNotify: true, stuckAfterMin: 90,
};

/** The settings as saved, a field saved before it existed taking its default; `auto` too, field by field (issue #630). */
export function failureSettingsOf(saved: Partial<FailureSettings> | undefined): FailureSettings {
  return { ...DEFAULT_FAILURE_SETTINGS, ...saved, auto: { ...DEFAULT_FAILURE_SETTINGS.auto, ...saved?.auto } };
}

export const FAILURE_SETTING_BOUNDS = {
  maxAttempts: { min: 0, max: 10 }, backoffSec: { min: 1, max: 3600 }, backoffFactor: { min: 1, max: 10 }, backoffMaxSec: { min: 1, max: 86400 },
  groupThreshold: { min: 2, max: 50 }, groupWindowMin: { min: 1, max: 10080 }, activeWindowMin: { min: 1, max: 1440 }, retentionDays: { min: 1, max: 3650 },
  handoffRetentionDays: { min: 1, max: 3650 }, stuckAfterMin: { min: 10, max: 1440 },
} as const;

/** The assessment a failed job carries (`Job.assessment`): what the Queue and Dashboard show beside its error. */
export interface JobAssessment {
  recordId: string;
  at: string;
  class: FailureClass;
  decision: FailureDecision;
  summary: string;
  reasons: string[];
  problemId?: string;
  problemTitle?: string;
  retryAt?: string;
}

/**
 * Why a failed job was handed off to a person (issue #516): its retries used up, a job-specific failure, its
 * decision's automatic action off, its run again refused, or its locked entry dismissed with nothing else to end it.
 */
export const HANDOFF_REASONS = ['retry_limit', 'person', 'auto_off', 'not_retried', 'dismissed'] as const;
export type HandoffReason = typeof HANDOFF_REASONS[number];

/**
 * How a hand-off ended: its item ran again (`nextJobId`), its job went on in its own agent session (`continued`, issue
 * #551), a person did the work by hand (`done_by_hand`) or decided it is not to be done (`wont_do`), or its job ended
 * finished. `cleared`: closed by the build before #551, with no resolution. Or, found stale by the sweep or at start
 * (issue #529): a newer job of its item exists (`superseded`), its item is closed at its source (`item_closed`), or
 * its job is gone (`job_gone`). Or its job is live again (`resumed`, issue #1777): a Continue or a resume by any other way
 * took it back to the queue, so it waits on nobody.
 */
export const HANDOFF_ENDS = ['run_again', 'continued', 'done_by_hand', 'wont_do', 'cleared', 'finished', 'superseded', 'item_closed', 'job_gone', 'resumed'] as const;
export type HandoffEnd = typeof HANDOFF_ENDS[number];

/**
 * What a person did about a hand-off (issue #551). `continue`: the job goes on with their note — in its own agent
 * session and work tree when it can resume, else a new job of its item told the failure and the note. `fixed`: they
 * fixed the cause (its environment, credentials, repository); its item runs again, told the note. `done_by_hand`:
 * they did the work themselves (a link to it, optional); its job ends finished. `wont_do`: it is not to be done, or it
 * was no real failure (the note says why); its job leaves the queue.
 */
export const HANDOFF_RESOLUTIONS = ['continue', 'fixed', 'done_by_hand', 'wont_do'] as const;
export type HandoffResolutionAction = typeof HANDOFF_RESOLUTIONS[number];

/**
 * A hand-off's resolution (issue #551): who resolved it, when, how, with their note and link. It goes back to the
 * job's item at its source (`writeBack`): on GitHub, one comment and the end label. `pending` is tried again at each
 * sync of the job's source, with the last error; `failed`: the source refused it for good (`writeBackError`); `none`:
 * the job has no source to tell, or its source takes no resolution.
 */
/** The ways a person acts on failures (issue #623): the UI, the operator CLI (`hopper problem|handoff|failure`), or an API token (issue #718). */
export const ACTION_VIAS = ['ui', 'cli', 'api'] as const;
export type ActionVia = typeof ACTION_VIAS[number];
/** The name a person acting through the operator CLI is kept under: the CLI's session signs in no person (issue #374). */
export const OPERATOR_CLI_NAME = 'operator CLI';
/** Who acted on a problem, a hand-off or a failure (issue #623): the person the session signed in, and the way. Kept in the events. */
export interface ActingPerson { person: string; via: ActionVia }

export interface HandoffResolution {
  action: HandoffResolutionAction;
  /** Who resolved it: the name of the person the UI session signed in. Never written to the source. */
  by: string;
  /** The way they resolved it (issue #623); absent on a resolution made before. */
  via?: ActionVia;
  at: string;
  note?: string;
  link?: string;
  /** Continue only: true when the job's own agent session resumed, false when a new job ran instead. */
  resumed?: boolean;
  writeBack: 'pending' | 'written' | 'failed' | 'none';
  writeBackError?: string;
}

/** Where a hand-off's resolution stands at its source (issue #1238): `written`, `failed` for good with why, else `pending`, with the error of the try before. */
export type ResolutionWrite = { state: 'pending'; error?: string } | { state: 'written' } | { state: 'failed'; error: string };

/**
 * Where a job's item is at its source (issue #621): `open`; `done` — closed as completed, by any means; `closed` —
 * closed any other way (not planned, a duplicate); `gone` — deleted, or no longer there.
 */
export const WORK_ITEM_STATES = ['open', 'done', 'closed', 'gone'] as const;
export type WorkItemState = typeof WORK_ITEM_STATES[number];

/** A pull request of a job's work (issue #621): one it opened, or one it pushed to (an updated pull request, issue #618). */
export interface WorkPullRequest {
  url: string;
  number: number;
  by: 'opened' | 'updated';
  state: 'open' | 'merged' | 'closed';
  draft: boolean;
  conflicting: boolean;
  /** An open one's checks (issue #1522: red checks on the job's own pull request); absent: it has none, or not known. */
  checks?: ChecksState;
}

/**
 * What a failed job's work shows at its source (issue #621): its item and the pull requests it opened or pushed to. The
 * source says it (`JobSource.workState`); the hand-off keeps the last answer with when it was asked (`checkedAt`).
 */
export interface WorkState {
  item: WorkItemState;
  pullRequests: WorkPullRequest[];
  checkedAt: string;
}

/** The work shipped (issue #621): a pull request of the job's merged, or its item closed as completed. Nothing is left to do. */
export const workShipped = (w: Pick<WorkState, 'item' | 'pullRequests'>): boolean =>
  w.item === 'done' || w.pullRequests.some((pr) => pr.state === 'merged');

/**
 * A hand-off (issue #516): a failed job automatic handling ended for, waiting on a person — Failures, Needs a person.
 * Open until a person resolves it (issue #551) or its item runs again; never dropped by age. It keeps what the assessment said, so it
 * outlives the failure record's retention.
 */
export interface Handoff {
  id: string;
  jobId: string;
  /** The failure record it came from; absent for a failed job never assessed. */
  recordId?: string;
  status: 'open' | 'closed';
  reason: HandoffReason;
  openedAt: string;
  decision?: FailureDecision;
  class?: FailureClass;
  summary: string;
  reasons: string[];
  error: string;
  problemId?: string;
  closedAt?: string;
  end?: HandoffEnd;
  /** Run again, superseded or continued: the job that follows — for `continued`, its own job, going on. */
  nextJobId?: string;
  /** What a person did about it (issue #551); absent for one closed by anything else. */
  resolution?: HandoffResolution;
  /** What its job's work showed at its source when last asked (issue #621); absent until asked, or when it cannot tell. */
  work?: WorkState;
  /** The TL;DR of its summary and reasons (issue #569), once a long one has one. */
  tldr?: Tldr;
  /** The hash of the text the model failed to write a TL;DR for (issue #1608): not asked again for that text. */
  tldrFailedOf?: string;
}

/**
 * Whether the daemon takes an action now, and why not. `soon` (issue #1010): the refusal clears by itself in a short time
 * (it runs again by itself, its end is reported to its source in a moment).
 */
export type Allowed = { ok: true } | { ok: false; why: string; soon?: true };

export interface ProblemView extends Problem {
  /** The jobs that wait on its release. */
  held: string[];
  /** Issue #2897: what the hopper did with each job an account's limit stopped: rerouted to a machine, or held. */
  limitDid?: string[];
  /** Issue #3348: it holds jobs and its cause was not seen again for the stuck time: it lets a probe job through. */
  stuck?: boolean;
  /** Issue #3483: an open Herdr required problem's herdr install pack: its URL, and the line to run on the machine. */
  install?: HerdrInstall;
  actions: { resolve: Allowed; release: Allowed };
}

/**
 * `priority`, `high` (issue #535): its job's live priority, and whether it is high priority; absent with its job gone.
 * `actions` (issue #551): whether each resolution is taken now, and why not. `continueResumes`: Continue resumes the
 * job's own agent session; false, it runs a new job. `signature`, `causeName`: its failure record's, while the
 * record is kept, so a person can name its cause from the card.
 */
/**
 * What a hand-off's card says first (issue #621): `whatHappened`, one plain sentence or a few, from its work state —
 * never the raw error —; the resolution to take (`recommended`) and why, in a few words; for Done, the link to the work.
 */
export interface HandoffCard {
  whatHappened: string;
  recommended: HandoffResolutionAction;
  why: string;
  link?: string;
}

export interface HandoffView extends Handoff {
  actions: { continue: Allowed; fixed: Allowed; doneByHand: Allowed; wontDo: Allowed };
  card: HandoffCard;
  continueResumes: boolean;
  signature?: string;
  causeName?: string;
  priority?: number;
  high?: boolean;
}

export interface FailureRecordView extends FailureRecord {
  actions: { retry: Allowed };
  priority?: number;
  high?: boolean;
}

export interface ProfileCount { key: string; count: number }

export interface SignatureStat {
  signature: string;
  /** Its cause's name, else its normalised text. */
  name: string;
  cls: FailureClass;
  count: number;
  /** Distinct jobs, and machines. */
  jobs: number;
  machines: number;
  lastAt: string;
  /** Recurs across jobs: on at least the grouping threshold of them. */
  general: boolean;
  /** Per day, oldest first, as `FailureProfile.days`. */
  trend: number[];
}

export interface FailureProfile {
  days: { day: string; count: number }[];
  signatures: SignatureStat[];
  byMachine: ProfileCount[];
  byRepo: ProfileCount[];
  byExecutor: ProfileCount[];
}

/** How many failures are left (issues #517, #1067), from the work-item ledger: both zero, none is left to look at. */
export interface FailureCounts {
  /** Work items in `failed`: the last attempt failed, nothing took its place, nobody dismissed it. */
  failed: number;
  /** Work items handed to a person on their failure: Needs a person. */
  needsPerson: number;
}

/** GET /api/failures. */
export interface FailuresView {
  now: string;
  counts: FailureCounts;
  settings: FailureSettings;
  causes: KnownCause[];
  /**
   * Every open hand-off (issue #516), oldest first, then those closed in the last day. Needs a person shows the open
   * ones; Ended the closed ones (issue #618).
   */
  handoffs: HandoffView[];
  /** Open problems, then those resolved in the last day. */
  problems: ProblemView[];
  /** Work not pushed (issue #1010): every ended job whose reap kept work, newest first, with Push it and Discard. */
  keptWork: KeptWorkView[];
  /**
   * Stuck work (issue #1010): every item that waits on a person — here, or on the Pull requests page; not a parked job (issue #2414) — by its
   * stuck cause, each with one bulk action or what a person does.
   */
  stuck: StuckCause[];
  /** The newest assessed failures still open: none that ended (issue #618). */
  recent: FailureRecordView[];
  /**
   * The failures that ended in the last day (issue #618): run again, settled, their hand-off closed or their job
   * finished. History: out of the open failures and the counts.
   */
  ended: FailureRecordView[];
  profile: FailureProfile;
}
