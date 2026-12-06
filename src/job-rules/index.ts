// The job rules (issue #172): what every job is told before its work tree and the protocol — the config
// record `job-rules`, a text, edited from the UI (POST /ui/api/job-rules) or with `hopper config set`.
// Read when each job starts, so an edit reaches the next job without a restart. While none is saved, a
// job gets the default: the publishing rule, the parallel-work rule, the writing style and the formatting. The work
// tree line and the protocol lines are fixed: the executors set the work tree up, and the hopper reads the markers back
// (src/executors/herdr/screen.ts). design.md "Job rules".
import type { ConfigRecords } from '../domain/ports.ts';
import { AUTH_PENDING_LINE } from '../domain/auth-pending.ts';
import { SCRATCH_AREA, WORKTREES_DIR } from '../domain/job-layout.ts';
import { asksOfSpec, followOnBrief, forkBrief, REVIEW_KINDS, REVIEW_SECTIONS, SUGGEST_PROTOCOL, type FollowOnOf, type ForkOf, type JobRulesView, type ReviewKind } from '../domain/types.ts';

/** The config record that holds them. */
export const JOB_RULES = 'job-rules';

const PUBLISHING_RULE = "[hopper publishing rule] Any text you send to GitHub (commit messages, branch names, pull request titles and bodies, issue text) describes the change and how it was verified, in neutral terms. Never quote or name the repository owner or any other person. Never include personal or machine details: email addresses, people's names, IP addresses, hostnames, tailnet names, home directory paths, usernames, machine or pane ids, port numbers of local machines, codes, tokens or secrets.";

const PARALLEL_WORK = [
  '[hopper parallel work] Other jobs run at the same time as this one, possibly in the same repos. Nothing orders or holds jobs for each other: no job waits for another.',
  'If your work overlaps another job\'s, sort it out yourself. Either state the assumptions you made about the other work, or make the needed fix in the other project and annotate it with which way the dependency runs (which work depends on which).',
];

/** The writing style (issue #571): every text a job writes for people is in Simplified Technical English. */
export const STE_RULE = '[hopper writing style] Write all text for people in Simplified Technical English (ASD-STE100): short sentences, one instruction per sentence, active voice, simple common words, one meaning per word.';

/** The formatting (issue #569): the UI renders what a job writes for a person as Markdown, so the job writes it so. */
export const MARKDOWN_RULE = '[hopper formatting] Format the text you write for a person in the hopper (a question, a research report, a proposal, a note) in Markdown: a short summary first, then sections and lists. Put names, paths and commands in code spans. Do not use raw HTML or images.';

/** What a job is told while no job rules are saved. */
export const DEFAULT_JOB_RULES = [PUBLISHING_RULE, ...PARALLEL_WORK, STE_RULE, MARKDOWN_RULE].join('\n');

/** Where a job's temporary files go, inside its work tree (design.md "Work tree", issue #1188). */
export const SCRATCH_DIR = `${WORKTREES_DIR}/${SCRATCH_AREA}`;

/**
 * The fixed line naming the job's work tree. With `scratch`, the job's own scratch dir, which the reap
 * removes when the job ends (issue #401); without, the work tree's shared one.
 */
export const workTreeRule = (cwd: string, scratch?: string): string => `[hopper work tree] This job's work tree is ${cwd}. Do all of the job's work inside it: clones, git worktrees, edits, builds, test runs, scratch and temporary files go under it. Never make or work in a copy of the code outside it, under /tmp or anywhere else. ${scratch
  ? `Temporary files, and clones or git worktrees made only for this job, go in ${scratch}: git ignores it, and your scratchpad points there. TMPDIR is a short directory of the job's own in /tmp, so a Unix socket path under it fits: use it for sockets and short-lived temp files, and keep clones and worktrees in the scratch dir. When the job ends, the hopper stops every process the job started and removes both directories, unless a repository in them holds uncommitted or unpushed work.`
  : `Temporary files go in ${cwd}/${SCRATCH_DIR}: git ignores it, and TMPDIR and your scratchpad point there.`} Running or installing what you built, and reading files elsewhere, is fine. If the job seems to need a work tree outside this one, ask instead.`;

/**
 * The fixed line of a job that runs in its own git worktree of its work tree (issue #379): the worktree is
 * the job's alone, in the work tree's workspace (issue #1103); the work tree is shared with the other jobs there. Git goes through the
 * worktree's origin only (issue #858): a clone or an ssh remote of the job's own bypassed the checkout and the hopper. With
 * `sharedDependencies`, its node_modules is a link to dependencies shared with the repository's other jobs
 * (issue #410).
 */
export const jobWorktreeRule = (path: string, cwd: string, sharedDependencies = false): string => `[hopper job worktree] Work in ${path}: a git worktree of ${cwd} made for this job alone, detached at its remote's default branch as just fetched (at its HEAD when it has no remote), and where you start. Make your branch in it. ${cwd} itself is shared with other jobs: never edit files, switch branches or build in it, and make no other clone or worktree of it for this job. Fetch and push through the worktree's origin only: never clone the repository again and never add a remote of your own, such as an ssh one. ${sharedDependencies
  ? 'Its node_modules is a link to dependencies shared with the other jobs of this repository: read-only. Before you add, remove or upgrade a dependency, replace the link with an install of your own (rm node_modules && npm ci). '
  : ''}The reap removes the worktree when the job ends, unless it holds uncommitted or unpushed work.`;

/** The protocol line on GitHub (issue #563): never a login of the job's own; the hopper's proxy, its help read only when needed. */
export const GITHUB_PROXY_LINE = 'Never log in to GitHub yourself: no gh auth login, no device code. This machine holds no GitHub token: git fetch and git push to GitHub go through the hopper by themselves, and a push goes only to a new branch of your own work. For any other GitHub operation (filing an issue, opening a pull request from your pushed branch, reading an issue and its discussion, a pull request, its diff, commits, checks and reviews, or a failed check\'s log, and the like), ask the hopper, which does it with its own GitHub connection: run sh "$HOPPER_GH" help to see how. Read GitHub only through the hopper: never curl api.github.com or a github.com page. To know where a pull request stands (its state, checks and merge conflicts), ask sh "$HOPPER_GH" pr status, not GitHub. To wait until its checks end, run sh "$HOPPER_GH" pr wait once, not pr status again and again. To wait until its merge conflicts change (the hopper tends, rebases and merges it by itself), run sh "$HOPPER_GH" pr wait --for mergeable once. Never read the same pull request or issue again and again in a loop with sleep: the hopper says so in its answer, and ends a wait on your own command that only polls after an hour. When your user cannot push to the repository of the job (sh "$HOPPER_GH" repo view --repo OWNER/NAME says canPush false), contribute through a fork: the help says how. Never ask a person for a check\'s log: read it through the hopper, and ask only when the hopper says it cannot read it. If the hopper cannot be reached from here (HOPPER_URL is not set, or hopper-gh or git to GitHub cannot connect to it), do not sign in to GitHub another way: end with HOPPER_FAILED and say that this machine cannot reach the hopper.';

/** The protocol line on a short outage (issue #752): the client door's 503 says since when; the job works on locally and waits to push. */
export const OUT_OF_REACH_LINE = 'When an answer says "the hopper is out of reach since <time>", the hopper is away for a short time. Keep the local work going: edit, build, test and commit. Wait to push and to ask the hopper, then try again in a few minutes. Never sign in another way.';

/** The protocol line on skills (issue #582; artifacts, issue #624): the catalog first, a skill loaded only when needed, a no taken as it is. */
export const SKILL_LINE = 'When you need something set up from outside this machine, or a credential (a read-only link to a cluster or an AWS account, a token for another service, and the like), or a place to show a person a visual you made (a diagram or a chart: the artifacts skill), ask the hopper what it can set up: run sh "$HOPPER_SKILL". Load a skill only when you need it. Never ask for a credential in a question. When the hopper says no, it says why: find another way.';

/**
 * The protocol line on infrastructure tools (issue #1502): run only in a job's sandbox, never on the machine. Run there,
 * they write credentials and caches into the job user's home (terraform's `~/.terraform.d`), and the credential check
 * then holds the machine (issue #1467).
 */
export const INFRA_TOOLS_LINE = '[hopper infra tools] Run infrastructure tools (terraform, aws, kubectl, helm, and the like) only in a sandbox the hopper starts for the job: ask for one with sh "$HOPPER_SKILL". Never run them on this machine itself: they write credentials and caches into its home, and a machine whose home holds credentials takes no new job. With no sandbox, read and edit infrastructure code only.';

/**
 * The protocol line on heavy steps (issue #2622 part 3, design.md "The heavy-step gate"): a build the job starts as
 * `./gradlew` is a path, which no shim on its PATH catches, so the job runs it through the gate itself.
 */
export const HEAVY_STEPS_LINE = '[hopper heavy steps] Run a JVM build (./gradlew, ./mvnw), a package install, a Playwright install or test run, or an image build as sh "$HOPPER_HEAVY" <command>, for example sh "$HOPPER_HEAVY" ./gradlew test. It waits while the machine\'s memory holds no more such work, and it says why. gradle, mvn, npm, pnpm, yarn, npx and playwright on PATH do this by themselves. Do not start a heavy step another way to get past the wait.';

/** The protocol line on a job's own wait (issue #483); a wait on its own command says so in `until:` (issue #1037). */
export const WAIT_LINE = 'When the job is blocked on something only a person or the outside world can do (access to be granted, a review, a release), and you have nothing else to do, end your message with a line containing only HOPPER_WAITING, then one line: for: <what you wait for>, one line: on: <what you wait on>, one of: pr <number> merge, pr <number> checks, pr <number> review, pr <number> change (for a pull request in another repository: pr <owner>/<name>#<number> checks, and the same for merge, review and change), job <id>, issue <number>, issue <number> change, branch <name>, deployment <environment>, signal <kind>:<ref> (for example signal incident:<id>), question <id>, sandbox approval, template approval, infra plan <id>, vault grant, own command, outside: not managed: <what>, outside: gated: <what>, outside: <what>, and, if you can, one line: until: <how you will know it happened>. You can add one line to say when the hopper checks: check: in <time> (when it checks next, for example in 20m), or check: after <time> or check: at <ISO time> (it wakes you then, if nothing else did before). The hopper wakes you when a pull request you wait on is merged or closed. While you wait, your session ends (but on your own command), and the hopper resumes it when what you wait on happens, maybe on another machine. A command you leave in the background ends with it, so never start a poll: name on: what the hopper can check. pr <number> change wakes you only when the pull request changes in a way that matters (a new review, its checks passed or failed, new commits, merge conflicts, merged or closed), never only because time passed. issue <number> change wakes you only when the issue changes in a way that matters (closed, a new reply on it, a label added or removed, assigned, its title or body edited). branch <name> wakes you only when the checks of the newest commit of that branch end (passed or failed), not while they run, and not for checks that ended before you wait. deployment <environment> wakes you only when a new deployment to that environment starts, or the newest one moves on (in progress, succeeded, failed), not while it waits in the queue. For an outside event the hopper cannot see, it wakes you only when a person ends the wait, or at the time your check: line names: so for one that ends by itself, name a check: line. While you wait, the hopper does not prompt you; a person can also end the wait. Never open a question only to wait. A wait only for a command of your own that runs in the background (a build, a test run) is not blocked: if you end your message with HOPPER_WAITING for it, write until: own command <its id> ends. A poll is never a command of your own: never write own command for it. Never wait in a loop for the hopper to tend, rebase or merge a pull request: it does that by itself, so go on with your work or end the job.';

/** The protocol line on a job's task count (issue #794): the job's progress is its tasks done of its task list. */
export const TASKS_LINE = 'Keep a task list for the job: the tasks that take it to done. When you make the list, and each time a task completes, write a line containing only: HOPPER_TASKS <completed>/<total>, for example HOPPER_TASKS 2/5. When the list changes, write the new total. The hopper shows this count as the progress of the job. When the work has many steps, or sub-tasks that are deliverables of their own, load the work skill first: sh "$HOPPER_SKILL" work.';

/**
 * The protocol line on decisions (issue #1059): a job with a clear path inside the standing rules takes it and goes on to
 * its pull request; it asks a person only in the cases named here, and says which rule does not settle it.
 */
export const DECIDE_LINE = '[hopper decisions] Decide and go on when a path is clear. The standing rules are these job rules and the rules of the repository (its AGENTS.md, CLAUDE.md, CONTRIBUTING.md and design documents). When one path is recommended and it stays inside the standing rules, take it and continue to the pull request: do not ask a question or write a proposal for a person to pick it. Ask a person only when: the paths differ in security or cost in a way the rules do not settle; you need a credential or access from outside; or the change is destructive. Then say which of these cases it is, and which rule does not settle it. A check that no CI runner can do (for example a live test on Windows) is not a reason to stop: write the manual check in the pull request body and continue. List each decision you made yourself in the pull request body, under a heading Decisions made, so a person can change it later.';

/**
 * The protocol line on the delivery path (issue #1458): where a job's change lands, how a change another repository needs
 * gets there (a required child a job of that repository delivers), what delivered means, and that production waits for a
 * person. A job that knew none of it asked a person to pick a delivery path; the repository's own stages (its landing
 * branch, its test environments) are its rules' to name, so the line names none.
 */
export const DELIVERY_LINE = '[hopper delivery] Your change lands in the job\'s own repository, through its pull request. A change that another repository needs is not yours to push or to hand to a person: file it as an issue on that repository with sh "$HOPPER_GH" issue create --repo OWNER/NAME --required, with what to change and why, and a job of that repository delivers it. Your issue is not done while that child is open, so follow it. The hopper labels a required child and assigns it to your user, so Intake lists it as a request card for a person to approve: when you have nothing else to do, end with HOPPER_WAITING with on: issue OWNER/NAME#N, as the hopper\'s answer says, and the hopper wakes you when it closes. A job with no issue of its own files it with no --required, and names it in its result. Do not ask a person to apply a patch. Do not ask a person to add the hopper label. Wait on a person only when the repository is not one the hopper works on (on: outside: not managed: <what>) or the step is gated, such as an infrastructure apply, a gitops apply or a production approval (on: outside: gated: <what>). A change is delivered only when it is merged on its repository\'s landing branch, its checks passed there, and it moved through the next stages the repository names (for example a deploy to a test environment). A pull request, a patch or an artifact is not delivered. Read the branch and the stages in the repository\'s own rules and documents (AGENTS.md, CONTRIBUTING.md, design and deploy documents). A release to production waits for a person\'s approval, and nothing short of that approval releases it: never release to production yourself. Do not ask a person to choose a delivery path: ask only about a real decision, as the decisions line says.';

/** The fixed protocol lines: the markers the hopper reads back. The last one is the turn anchor. */
export const PROTOCOL_LINES: readonly string[] = [
  // Decide and proceed (issue #1059): before the question line, so a job reads when not to ask first.
  DECIDE_LINE,
  '[hopper protocol] When you need an answer from the user, ask exactly one question, in Simplified Technical English (ASD-STE100), in Markdown: one short sentence that says what you need first, then the context, with the options as a numbered list. End your message with a line containing only: HOPPER_QUESTION',
  // How to suggest research or a proposal first, on a question (issue #548).
  SUGGEST_PROTOCOL,
  // Each review section's (issues #537, #543): how to come back with a research report, a proposal.
  ...REVIEW_KINDS.map((k) => REVIEW_SECTIONS[k].protocol),
  // The delivery path (issue #1458): where a change lands, a required child for another repository, production waits.
  DELIVERY_LINE,
  // GitHub through the hopper (issue #563): a job never logs in to GitHub; `hopper-gh` is kept beside its proxy token.
  GITHUB_PROXY_LINE,
  // A short outage (issue #752): the client door holds, then says since when; the job works on locally.
  OUT_OF_REACH_LINE,
  // Skills (issue #582): `hopper-skill` beside it, the catalog in a few lines.
  SKILL_LINE,
  // Infrastructure tools (issue #1502): only in the job's sandbox, never on the machine.
  INFRA_TOOLS_LINE,
  // Heavy steps (issue #2622 part 3): a build, an install, a browser run or an image build through the job's gate.
  HEAVY_STEPS_LINE,
  // A login (issue #476); its outcome, said by the job that asked for it (issue #1110, `hopper-login`).
  AUTH_PENDING_LINE,
  // A job's task count (issue #794): its progress, x/y, as each task completes; never a clock.
  TASKS_LINE,
  // A job's own wait (issue #483): blocked on a person or the outside world, it says so; never a question only to wait.
  WAIT_LINE,
  'When the job is completely finished, end your final message with a line containing only: HOPPER_DONE',
  'If the job cannot be done, end with a line containing only: HOPPER_FAILED followed by the reason.',
];

/** What a job asked for a review section's special job (issues #537, #543) is told after its job rules. */
export const askLine = (kind: ReviewKind): string => REVIEW_SECTIONS[kind].ask;

/**
 * The job rules a job starting now is told: with its first ask, when it asks for any (research before the proposal),
 * and what follows once that one is accepted.
 */
export function withAsks(jobRules: string, spec: { proposal?: true; research?: true }, forkOf?: ForkOf, followOn?: FollowOnOf): string {
  const [first, ...then] = asksOfSpec(spec);
  // A proposal's follow-on (issue #651) is told the path it continues.
  if (!first) return followOn ? `${jobRules}\n${followOnBrief(followOn)}` : jobRules;
  const after = then.length > 0 ? `\nOnce your ${REVIEW_SECTIONS[first].noun} is accepted, you are asked for the ${then.map((k) => REVIEW_SECTIONS[k].noun).join(', then the ')} in this same session.` : '';
  // A fork (issue #548) is told the question it was forked from, and the aspect.
  return `${jobRules}\n${askLine(first)}${after}${forkOf ? `\n${forkBrief(forkOf)}` : ''}`;
}

/** The lines after the job rules, as the UI shows them: the work tree (named `<work tree>`), then the protocol. */
export const FIXED_JOB_LINES: readonly string[] = [workTreeRule('<work tree>', `<work tree>/${SCRATCH_DIR}/<job id>`), ...PROTOCOL_LINES];

/** The most an edit may write: the job rules go into every job's prompt. */
export const JOB_RULES_MAX_BYTES = 16 * 1024;

/** Why `raw` cannot be the job rules, or undefined. */
export function jobRulesProblem(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return 'the job rules are a text';
  const bytes = Buffer.byteLength(raw, 'utf8');
  return bytes > JOB_RULES_MAX_BYTES ? `the job rules may hold at most 16 KiB; this is ${bytes} bytes` : undefined;
}

const saved = (config: ConfigRecords): string | undefined => {
  const raw = config.read(JOB_RULES);
  return typeof raw === 'string' ? raw : undefined;
};

/** What a job starting now is told: the saved text (even empty), else the default. */
export function readJobRules(config: ConfigRecords): string {
  return saved(config) ?? DEFAULT_JOB_RULES;
}

/** The job rules as the UI reads them; `version` is the record's. */
export function jobRulesView(config: ConfigRecords): JobRulesView {
  const text = saved(config);
  return { text: text ?? DEFAULT_JOB_RULES, version: config.version(JOB_RULES), missing: text === undefined, default: DEFAULT_JOB_RULES, fixed: [...FIXED_JOB_LINES] };
}

export type JobRulesEdit = { ok: true; view: JobRulesView } | { ok: false; code: 'invalid' | 'conflict'; error: string };

/** Replace the job rules with `text` if they are still at `version`. */
export function writeJobRules(config: ConfigRecords, text: string, version: string): JobRulesEdit {
  const problem = jobRulesProblem(text);
  if (problem) return { ok: false, code: 'invalid', error: problem };
  if (!config.write(JOB_RULES, text, version)) return { ok: false, code: 'conflict', error: 'the job rules changed since they were read; reload and edit again' };
  return { ok: true, view: jobRulesView(config) };
}
