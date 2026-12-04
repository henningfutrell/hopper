// Opening a job's pane and getting Claude ready in it: workspace, tab, Claude's config seeded where the machine
// has none, agent start, and the screens Claude shows before its prompt (startup.ts). docs/design.md "Phase 2" →
// "Start", "Startup screens".

import { randomUUID } from 'node:crypto';
import type { Clock, ExecutionContext, ExecutionOutcome } from '../../domain/ports.ts';
import { HerdrError, type HerdrClient } from './client.ts';
import { createKeyedTab, nextPaneKey } from './pane-key.ts';
import type { Interrupt, Sleep } from './monitor.ts';
import { abortReason, tail } from './monitor.ts';
import type { ClaudeJobPayload } from './payload.ts';
import {
  JOB_WORKTREE_MARK, JOB_WORKTREE_RUNNING, jobStartFetches, checkoutOf, jobWorktreeOf, jobWorktreeOutcome, makeJobWorktreeCommand, passFetchKey,
  type PassFetches,
} from './job-worktree.ts';
import { SCOPE_MARK, enterScopeCommand, scopeCheckCommand, scopeOutcome } from './job-scope.ts';
import { scopeLimitsOf, type JobLimits } from '../../domain/job-limits.ts';
import { DEPS_MARK, depsOutcome, shareDepsCommand } from './shared-deps.ts';
import { scopeUnitOf } from '../../client/reap.ts';
import { enterRuntime, enterSandbox } from './start-isolation.ts';
import { restoreCheckpoint } from './restore.ts';
import { windowsShellOf } from './windows-shell.ts';
import { buildDefaultsEnv } from '../../domain/build-defaults.ts';
import { nodeReportEnv } from '../../domain/heap-aborts.ts';
import { jobScratchOf, worktreesOf } from '../../domain/job-layout.ts';
import { awaitOnScreen, shows } from './pane-wait.ts';
import { seedClaudeConfig, settleStartup } from './startup.ts';
import { shellQuote } from '../ssh.ts'; import { traceJobStep } from '../../telemetry/job-steps.ts';
import { ENV_SCOPE_VARIABLE, withEnvKeep } from '../../sandbox/env-scope.ts'; import { EGRESS_ROUTE_VARIABLE } from '../../sandbox/egress-script.ts'; import { receiverOf, withUsageReceiver } from './usage-receiver.ts'; import { mcpConfigPathOf, withMcpRegistry } from '../mcp-config.ts';

export const WORKSPACE_LABEL = 'hopper';
const START_TIMEOUT_MS = 60000;
const SHELL_RETRY_MS = 100;
/** What the scratch command prints last, so the hopper knows the shell ran it. */
export const SCRATCH_READY = 'hopper-scratch-ready';
/** What it prints instead when the shell cannot enter the work tree or make the scratch dir (issue #323). */
export const SCRATCH_UNUSABLE = 'hopper-scratch-unusable';
const SCRATCH_WAIT_MS = 1000;
/** How long the job worktree command may take: it fetches first (issue #379), or clones the job's repository (issue #361). */
const JOB_WORKTREE_WAIT_MS = 10 * 60000;
/** How long the shell has to start the job worktree command, and how often it is typed, before the start is tried again (issue #518). */
const JOB_WORKTREE_RUNNING_WAIT_MS = 10000;
const JOB_WORKTREE_TYPINGS = 3;
/** How long restoring a checkpoint may take (issue #921): it gets the parts from the hopper and may fetch the base. */
/** How long sharing dependencies may take: the first job with a lockfile installs them (issue #410). */
const DEPS_WAIT_MS = 15 * 60000;
/** A machine's scratch age when it sets none: an entry of shared dependencies nothing links to goes after it. */
const SCRATCH_MAX_AGE_HOURS = 24;

/** What grants Claude every permission: the flag, and the permission mode that means the same. */
const YOLO_FLAG = '--dangerously-skip-permissions';
const GRANTS_ALL = new Set([YOLO_FLAG, '--allow-dangerously-skip-permissions', '--permission-mode=bypassPermissions']);
/** Claude's own setting that the bypass permissions warning was accepted, given on the command line. */
export const YOLO_SETTINGS = JSON.stringify({ skipDangerousModePermissionPrompt: true });

/**
 * The arguments Claude starts with (issue #267, design.md "Yolo"): the instance's `yolo` decides
 * whether Claude has every permission, never its `args`. Yolo puts the flag first, with the setting that
 * its warning was accepted unless the args name settings of their own; not yolo drops every argument
 * that would grant it, so Claude asks and the hopper takes each dialog to the job's answerers.
 */
export function claudeArgsFor(yolo: boolean, args: readonly string[]): string[] {
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (GRANTS_ALL.has(args[i]!)) continue;
    if (args[i] === '--permission-mode' && args[i + 1] === 'bypassPermissions') { i++; continue; }
    rest.push(args[i]!);
  }
  if (!yolo) return rest;
  const named = rest.some((a) => a === '--settings' || a.startsWith('--settings='));
  return [YOLO_FLAG, ...(named ? [] : ['--settings', YOLO_SETTINGS]), ...rest];
}

/** What a job keeps in `job.executorState`. */
export interface PaneState {
  session?: string;
  /** The attached machine's ssh destination; absent → this machine's herdr. */
  ssh?: string;
  /** A client target's: which machine (design.md "Client targets"). */
  client?: { machine: string };
  workspaceId: string;
  tabId: string;
  paneId: string;
  /**
   * The pane's terminal when the hopper opened it (issue #1465): another one means herdr restored the pane after a server
   * restart, in a shell without the tab's environment. Absent: a pane opened before the check, never checked.
   */
  terminal?: string;
  /** The agent session Claude runs in (issue #1465): resumed in a new pane when herdr restored this one. */
  agentSession?: string;
  agentName: string;
  cwd: string;
  /** The job's own git worktree of `cwd` or of `checkout`, in `cwd`'s workspace, where Claude runs (issues #379, #1103). Absent: Claude runs in `cwd`. */
  jobWorktree?: string;
  /** The checkout of the job's repository its worktree was made of, when `cwd` is not the job's repository (issues #361, #1103). */
  checkout?: string;
  /** The job's environment is scoped (issue #2849 part 5), or its connections routed (part 2): its user's setting asked it at the pane's start. */
  envScoped?: boolean; egressRouted?: boolean;
  /** The job's own container runtime's dir in its scratch dir (issue #1295), when it got one: its resource ledger names it (issue #2504). */
  containerRuntime?: string;
  /** The systemd user scope the pane's shell runs in (issue #410). Absent: the machine has none; the reap goes by HOPPER_JOB_ID. */
  scope?: string;
  /** The job worktree's node_modules links to dependencies shared with the repository's other jobs (issue #410). */
  sharedDependencies?: boolean;
  laneId: string;
  /** The turn in flight, recorded at every send, so a restarted daemon can watch it again. */
  turn?: TurnAnchor;
  /**
   * state_change_seq when the turn stopped on a question: Claude moving past it means the owner answered in the pane.
   * Named before parked jobs (issue #501), which it has nothing to do with; kept, as jobs on a question hold it.
   */
  parkedSeq?: number;
  /** The waiting turn waits at a dialog Claude Code denies by itself at this time (issue #376). */
  lapsesAt?: string;
  /** The login the turn waits on (issue #476): Claude going on by itself completes it. */
  login?: { id: string; tool: string };
  /** What the resumed agent is told first: its checkpoint's patch applied only in part here (issue #2428). */
  restoreNote?: string;
}

/** What the monitor needs to find one turn's outcome: design.md "Turn anchor (B1)". */
export interface TurnAnchor {
  /** state_change_seq read just before the send. */
  seq: number;
  /** Last line of what was sent, as Claude echoes it. */
  anchor: string;
  /** Claude was at a dialog when we sent. */
  blockedAtSend: boolean;
  /** What was sent, to send again when it never reached Claude (issue #278). Absent in turns saved before. */
  text?: string;
  /**
   * Nothing of it reached Claude (issue #534): Claude stood at a dialog before `text` was sent, and the job asked the
   * dialog as its question. `text` is sent once the dialog is answered.
   */
  unsent?: true;
  /**
   * Markers in the turn's first that many lines are left out (issue #483): the job's own wait, already taken. Claude
   * went on from it by itself, in the same turn.
   */
  markersAfter?: number;
}

export interface StartDeps {
  herdr: HerdrClient;
  clock: Clock;
  sleep: Sleep;
  pollMs: number;
  /** How long Claude's input box stays on screen at startup before Claude is taken as ready; default PROMPT_STEADY_MS (startup.ts). */
  promptSteadyMs?: number;
  claudeArgs: string[];
  trustWorkdir: boolean;
  /** Claude starts with every permission granted: its warning about that is accepted at startup. */
  yolo: boolean;
  /** Claude's config seeded where the machine has none, and its first-run screens answered with their defaults (issue #533). */
  unattended: boolean;
  /** A work tree that is the top of a git repository gets each job its own worktree of it (issue #379). */
  jobWorktrees: boolean;
  /** A job worktree's node_modules is linked to dependencies shared with the repository's other jobs (issue #410). */
  sharedDependencies: boolean;
  /** A new agent session id (issue #501); default a random UUID, as Claude's `--session-id` takes. */
  newSession?: () => string;
  /** Which work trees a start fetched in this sync pass (issue #858); default the process's own. */
  passFetches?: PassFetches;
}

/**
 * A start that did not finish in time (issue #462): the pane's shell or Claude never came up. Nothing of
 * the job has run yet, so the executor may try it again in a new pane. `error` carries the pane's last output.
 */
export interface StartTimedOut { startTimedOut: string }

export const agentNameFor = (jobId: string): string => `jh-${jobId.slice(0, 8)}`;

/**
 * The job's own scratch dir (src/domain/job-layout.ts): Claude's scratchpad, every temp file, and the clones it makes only
 * for this job. Its own, so the reap can remove it when the job ends (issue #401, reap.ts).
 */
export { jobScratchOf };

/** Makes the job's scratch dir, `.worktrees` git-ignored as one (design.md "Work tree", issue #1188). */
export const mkScratchCommand = (cwd: string, jobId: string): string =>
  `mkdir -p ${shellQuote(jobScratchOf(cwd, jobId))} && printf '*\\n' > ${shellQuote(`${worktreesOf(cwd)}/.gitignore`)}`;

/**
 * The job's temp link (issue #506), its TMPDIR: a short link to its scratch dir. A Unix socket path takes at most 108
 * bytes, and a tool binds its sockets under TMPDIR (Chromium's `org.chromium.Chromium.XXXXXX/SingletonSocket`
 * alone takes 45), so the scratch dir's own path left too little room. What is written through it lands in
 * the scratch dir all the same; the reap removes the link.
 */
export const jobTmpOf = (jobId: string): string => `/tmp/hopper-${jobId}`;

/**
 * What every job's tools get, whatever its payload says (issue #1502): terraform's version check off, so terraform run on
 * the machine writes no `~/.terraform.d`, which the credential check reads as infra credentials.
 */
export const JOB_TOOL_ENV: Readonly<Record<string, string>> = { CHECKPOINT_DISABLE: '1' };

/**
 * JOB_TOOL_ENV and the build defaults (issue #2622, src/domain/build-defaults.ts) with Gradle's idle timeout (issue #2489),
 * and with the job's memory limit (`limits`, its scope's) Node's heap at a share of it (issue #2721); with the job's temp dir
 * (`tmp`), Node's report on a heap that runs out written there (issue #2722, src/domain/heap-aborts.ts), before the
 * NODE_OPTIONS the build defaults give, else the payload's own.
 */
export const jobToolEnv = (env: Readonly<Record<string, string>> = {}, limits?: JobLimits, tmp?: string): Record<string, string> => {
  const tools: Record<string, string> = { ...JOB_TOOL_ENV, ...buildDefaultsEnv(env, limits) };
  const own = tools.NODE_OPTIONS ?? env.NODE_OPTIONS;
  return tmp ? { ...tools, ...nodeReportEnv(tmp, own ? { NODE_OPTIONS: own } : {}) } : tools;
};

/** Points the job's temp link at its scratch dir; fails when the link there is not that. */
export const linkTmpCommand = (scratch: string, jobId: string): string => {
  const link = shellQuote(jobTmpOf(jobId));
  return `ln -sfn ${shellQuote(scratch)} ${link} && [ "$(readlink ${link})" = ${shellQuote(scratch)} ]`;
};

/**
 * The job's temp dir (issue #691): its temp link, except under Git for Windows (MSYS, Cygwin), whose `ln -s` copies
 * the directory or names it as `/c/…` where the work tree said `C:/…`. There TMPDIR and Claude's temp dir are the
 * scratch dir itself, set in the pane's shell, where Claude starts.
 */
export const tmpCommand = (scratch: string, jobId: string): string => {
  const s = shellQuote(scratch);
  return `{ case "$(uname -s 2>/dev/null)" in MINGW*|MSYS*|CYGWIN*) export TMPDIR=${s} CLAUDE_CODE_TMPDIR=${s};; *) ${linkTmpCommand(scratch, jobId)};; esac; }`;
};

/** Makes the job's scratch dir, git-ignored, and its temp dir; prints the ready or unusable marker. */
export const scratchCommand = (cwd: string, jobId: string, make: boolean): string => {
  const scratch = jobScratchOf(cwd, jobId);
  return `${make ? `mkdir -p ${shellQuote(cwd)} && ` : ''}cd ${shellQuote(cwd)} && ${mkScratchCommand(cwd, jobId)}`
    + ` && ${tmpCommand(scratch, jobId)} && printf 'hopper-scratch-%s\\n' ready || printf 'hopper-scratch-%s\\n' unusable`;
};

/**
 * Create the tab and record it at once, before anything can fail in it. The tab's environment
 * points Claude's scratchpad and every temp file at the scratch dir.
 */
export async function openPane(d: StartDeps, ctx: ExecutionContext, cwd: string, env: Record<string, string>): Promise<PaneState> {
  const tmp = jobTmpOf(ctx.job.id);
  const workspaceId = await d.herdr.ensureWorkspace(WORKSPACE_LABEL, cwd);
  const { tabId, paneId, terminalId } = await createKeyedTab(d, ctx, {
    workspaceId, cwd, label: `${ctx.laneId} · ${nextPaneKey(ctx)}`,
    // HOPPER_JOB_ID and the scratch dir come from the hopper; a payload cannot move them. Claude Code's
    // countdown that denies a dangerous rm by itself is off (issue #376): the question climbs to the owner,
    // which takes longer than its two minutes.
    // Unattended (issue #533), Claude never updates itself in a job's pane, so no update notice stands in its way.
    // JOB_TOOL_ENV (issue #1502): terraform's version check off, so it writes nothing into the machine's home; Gradle's
    // daemon idles 5 minutes at most (issue #2489); Gradle, Kotlin and Maven get capped build defaults (issue #2622); Node a
    // heap of its scope's memory limit (issue #2721), and it writes a report into the job's temp dir when its heap runs out
    // (issue #2722).
    // With the job's environment scoped (issue #2849 part 5), the names of all of it in HOPPER_ENV_KEEP: its sandbox
    // runner keeps them, and of the machine's environment only what the setting keeps.
    env: withEnvKeep({ ...env, CLAUDE_CODE_TMPDIR: tmp, TMPDIR: tmp, HOPPER_JOB_ID: ctx.job.id, CLAUDE_CODE_DISABLE_DANGEROUS_RM_TIMEOUT: '1', ...jobToolEnv(env, scopeLimitsOf(ctx.machine), tmp), ...(d.unattended ? { DISABLE_AUTOUPDATER: '1' } : {}) }),
  });
  const state: PaneState = {
    ...(d.herdr.session ? { session: d.herdr.session } : {}),
    ...(ctx.machine.ssh && ctx.machine.herdr ? { ssh: ctx.machine.ssh } : {}),
    ...(ctx.machine.client ? { client: { machine: ctx.machine.id } } : {}),
    workspaceId, tabId, paneId, ...(terminalId ? { terminal: terminalId } : {}), agentName: agentNameFor(ctx.job.id), cwd, laneId: ctx.laneId,
    ...(env[ENV_SCOPE_VARIABLE] ? { envScoped: true } : {}), ...(env[EGRESS_ROUTE_VARIABLE] ? { egressRouted: true } : {}),
  };
  ctx.saveState({ ...state });
  return state;
}

/**
 * Make the scratch dir in the pane's own shell, so on whichever machine the work tree is; its
 * `.gitignore` hides it from git. The shell enters the work tree first: herdr opens a tab whose cwd
 * does not exist there in the home instead, so only the shell can say the work tree is not usable,
 * and then the job fails at once with what it said (issue #323). The jobs directory, and a work tree
 * under it, the shell makes first (`make`, issue #314). A fresh shell drops what is typed before its
 * prompt, so the command runs again until its output shows. The command is POSIX shell: a pane whose
 * shell is PowerShell or cmd fails the job at once, naming it (issue #367). Null when made, else the failure.
 */
async function makeScratch(d: StartDeps, ctx: ExecutionContext, s: PaneState, make: boolean): Promise<ExecutionOutcome | StartTimedOut | null> {
  const command = scratchCommand(s.cwd, ctx.job.id, make);
  for (let waited = 0; waited < START_TIMEOUT_MS; waited += SCRATCH_WAIT_MS) {
    if (ctx.signal.aborted) return null;
    await d.herdr.runInPane(s.paneId, command);
    await d.herdr.waitOutput(s.paneId, SCRATCH_READY, SCRATCH_WAIT_MS);
    // herdr's answer is not taken for the screen (issue #518): the line itself shows it ran.
    const screen = await d.herdr.read(s.paneId, { source: 'recent-unwrapped', lines: 40 });
    if (shows(SCRATCH_READY)(screen)) return null;
    if (shows(SCRATCH_UNUSABLE)(screen)) {
      return { kind: 'failed', error: `the work tree ${s.cwd} is not usable on ${ctx.machine.id}: ${tail(screen, 10)}` };
    }
    const shell = windowsShellOf(screen);
    if (shell) {
      return { kind: 'failed', error: `the shell of pane ${s.paneId} on ${ctx.machine.id} is ${shell}, and the hopper needs a POSIX shell (sh, bash, zsh) there: make one herdr's default shell for the hopper's herdr session on that machine (README "A Windows computer")` };
    }
  }
  return { startTimedOut: `pane ${s.paneId} never ran the scratch dir command within ${START_TIMEOUT_MS} ms` };
}

/**
 * Move the pane's shell into the job's own systemd user scope (issue #410, job-scope.ts), when the machine
 * has a user manager: everything the job starts is then in it, and the reap stops it. The shell is replaced
 * by a new one, which drops what is typed before its prompt, so the check runs again until it answers.
 * A machine without systemd, or a shell that did not land in the scope, goes on without one. Null when
 * done, else the failure (the shell never answered: the pane is gone or hung).
 */
async function enterScope(d: StartDeps, ctx: ExecutionContext, s: PaneState): Promise<StartTimedOut | null> {
  await d.herdr.runInPane(s.paneId, enterScopeCommand(ctx.job.id, scopeLimitsOf(ctx.machine)));
  for (let waited = 0; waited < START_TIMEOUT_MS; waited += SCRATCH_WAIT_MS) {
    if (ctx.signal.aborted) return null;
    if (await d.herdr.waitOutput(s.paneId, SCOPE_MARK, SCRATCH_WAIT_MS)) {
      const outcome = scopeOutcome(await d.herdr.read(s.paneId, { source: 'recent-unwrapped', lines: 40 }));
      if (outcome === 'entered') {
        s.scope = scopeUnitOf(ctx.job.id);
        ctx.saveState({ ...s });
        return null;
      }
      if (outcome) return null;
    }
    await d.herdr.runInPane(s.paneId, scopeCheckCommand(ctx.job.id));
  }
  return { startTimedOut: `pane ${s.paneId} never answered where its shell runs within ${START_TIMEOUT_MS} ms` };
}

/**
 * Make the job its own git worktree and move the pane's shell into it (issues #379, #361, #431, #1103): of the work
 * tree when that is the top of the job's git repository; else of the checkout of the job's repository in the work
 * tree's workspace, fetched or cloned there first. `s` then names it, saved, and it is reported as the job's work tree.
 * With job worktrees off, only the checkout is made, and the job runs in the work tree. Git refusing fails
 * the job with what it said. The command says first that it runs: a shell that lost or mangled it (issue
 * #518, a zsh whose start-up files were busy) gets the line cleared and the command typed again, and one
 * that never runs it times the start out, to be tried again in a new pane. A run again finds the worktree
 * the first one made and enters it. `url`: the repository's clone URL when it is not GitHub's (a GitLab project, issue #1448
 * part 3).
 */
async function enterJobWorktree(d: StartDeps, ctx: ExecutionContext, s: PaneState, repo: string | undefined, url?: string): Promise<ExecutionOutcome | StartTimedOut | null> {
  if (repo) ctx.progress(`fetching or cloning ${repo}'s checkout in the work tree's workspace`);
  // One fetch per repository per sync pass on each machine (issue #858): a later start in the pass takes what it got.
  const fetches = d.passFetches ?? jobStartFetches;
  const key = passFetchKey(ctx.machine.id, s.cwd, repo);
  const fetch = !fetches.fresh(key);
  const command = makeJobWorktreeCommand(s.cwd, ctx.job.id, { ...(repo ? { repo } : {}), ...(url ? { url } : {}), worktrees: d.jobWorktrees, fetch });
  for (let typed = 1; ; typed++) {
    await d.herdr.runInPane(s.paneId, command);
    const running = await awaitOnScreen(d, ctx, s.paneId, JOB_WORKTREE_RUNNING, shows(JOB_WORKTREE_RUNNING), JOB_WORKTREE_RUNNING_WAIT_MS);
    if (running.found || ctx.signal.aborted) break;
    if (typed >= JOB_WORKTREE_TYPINGS) {
      return { startTimedOut: `pane ${s.paneId} never ran the job worktree command (typed ${typed} times): ${tail(running.screen, 10)}` };
    }
    ctx.progress(`the shell did not run the job worktree command; typing it again (${typed + 1} of ${JOB_WORKTREE_TYPINGS})`);
    await d.herdr.sendKeys(s.paneId, ['ctrl+c']);
  }
  if (ctx.signal.aborted) return null;
  const { found: outcome, screen } = await awaitOnScreen(d, ctx, s.paneId, JOB_WORKTREE_MARK, jobWorktreeOutcome, JOB_WORKTREE_WAIT_MS);
  if (outcome === 'none' || ctx.signal.aborted) return null;
  const ofCheckout = outcome === 'checkout' && repo;
  const path = ofCheckout ? jobWorktreeOf(s.cwd, ctx.job.id, repo) : jobWorktreeOf(s.cwd, ctx.job.id);
  if (outcome !== 'made' && !ofCheckout) {
    return { kind: 'failed', error: outcome === 'unmade' ? `the job worktree ${path} could not be made on ${ctx.machine.id}: ${tail(screen, 10)}`
      : `pane ${s.paneId} never made the job worktree within ${JOB_WORKTREE_WAIT_MS} ms: ${tail(screen, 10)}` };
  }
  if (fetch) fetches.fetched(key);
  s.jobWorktree = path;
  if (ofCheckout) s.checkout = checkoutOf(s.cwd, repo);
  ctx.saveState({ ...s });
  ctx.workTree(path);
  return null;
}

/**
 * Link the job worktree's node_modules to the dependencies its lockfile shares with the repository's other
 * jobs, installing them first when no job has (issue #410, shared-deps.ts). Whatever it says, the job goes
 * on: a failed install is the job's to redo. Only a shell that never answers fails it.
 */
async function shareDependencies(d: StartDeps, ctx: ExecutionContext, s: PaneState): Promise<ExecutionOutcome | null> {
  ctx.progress('sharing dependencies with the repository\'s other jobs');
  await d.herdr.runInPane(s.paneId, shareDepsCommand(s.cwd, s.jobWorktree!, ctx.machine.sweep?.scratchMaxAgeHours ?? SCRATCH_MAX_AGE_HOURS));
  const { found: outcome, screen } = await awaitOnScreen(d, ctx, s.paneId, DEPS_MARK, depsOutcome, DEPS_WAIT_MS);
  if (ctx.signal.aborted) return null;
  if (!outcome) return { kind: 'failed', error: `pane ${s.paneId} never shared dependencies within ${DEPS_WAIT_MS} ms: ${tail(screen, 10)}` };
  if (outcome === 'linked' || outcome === 'installed') {
    s.sharedDependencies = true;
    ctx.saveState({ ...s });
  }
  ctx.progress(`dependencies: ${outcome ?? 'unknown'}`);
  return null;
}

/**
 * herdr's agent start, its timeout (`timeout`: Claude never came up while herdr waited, issue #462) answered
 * as a start that timed out, with the pane's last output.
 */
async function startAgent(d: StartDeps, s: PaneState, args: string[]): Promise<Awaited<ReturnType<HerdrClient['startAgent']>> | StartTimedOut> {
  try {
    return await d.herdr.startAgent({ name: s.agentName, paneId: s.paneId, args, timeoutMs: START_TIMEOUT_MS });
  } catch (err) {
    if (!(err instanceof HerdrError) || err.code !== 'timeout') throw err;
    const screen = await d.herdr.read(s.paneId, { source: 'visible', lines: 60 }).catch((e: unknown) => `(the pane could not be read: ${(e as Error).message})`);
    return { startTimedOut: `herdr: ${err.message}: ${tail(screen, 30)}` };
  }
}

/**
 * Start Claude in the pane, in the job's own worktree when it gets one (`s` moves there). Resolves null
 * when Claude is ready for the prompt (or the signal fired — the caller checks), a start that timed out
 * (issue #462), else the failure to report; the caller closes the pane. Claude starts in a session whose id
 * the hopper chose, or (`resume`) resumes that session (issue #501); once it is up, the id is the job's
 * `agentSession`. A parked job's worktree is still there: the worktree command finds it and enters it. `restore`: the
 * command that rebuilds the job's work from its checkpoint in a new worktree (issue #921), run before Claude resumes.
 * `receiver`: the usage receiver's URL (issue #3019 part 4), which Claude exports its OpenTelemetry log events to, and whether with its prompts' text (issue #3023 part 24).
 * `mcpConfig`: the job's MCP config file while the MCP registry is on for it (issue #3176 part 7): Claude's only MCP config.
 */
export async function startClaude(d: StartDeps, ctx: ExecutionContext, s: PaneState, p: ClaudeJobPayload, resume?: string, restore?: string, receiver?: { url: string; prompts: boolean }, mcpConfig?: string): Promise<ExecutionOutcome | StartTimedOut | null> {
  const unmade = await makeScratch(d, ctx, s, p.makeWorkTree === true);
  if (unmade || ctx.signal.aborted) return unmade;
  const unscoped = await enterScope(d, ctx, s);
  if (unscoped || ctx.signal.aborted) return unscoped;
  const unruntimed = await enterRuntime(d, ctx, s);
  if (unruntimed || ctx.signal.aborted) return unruntimed;
  const unsandboxed = await enterSandbox(d, ctx, s);
  if (unsandboxed || ctx.signal.aborted) return unsandboxed;
  if (d.jobWorktrees || p.repo) {
    const unentered = await traceJobStep(ctx.job.id, 'worktree', () => enterJobWorktree(d, ctx, s, p.repo, p.repoUrl),
      (r) => (r === null ? (s.jobWorktree ? 'made' : 'none') : 'startTimedOut' in r ? 'timed_out' : 'failed'));
    if (unentered || ctx.signal.aborted) return unentered;
    if (restore) {
      const unrestored = await restoreCheckpoint(d, ctx, s, restore);
      if (unrestored || ctx.signal.aborted) return unrestored;
    }
    if (s.jobWorktree && d.sharedDependencies) {
      const unshared = await shareDependencies(d, ctx, s);
      if (unshared || ctx.signal.aborted) return unshared;
    }
  }
  // Restoring a checkpoint needs the job's own worktree (issue #921): without one, the job fails here.
  if (restore && !d.jobWorktrees && !p.repo) return restoreCheckpoint(d, ctx, s, restore);
  if (d.unattended) await seedClaudeConfig(d, ctx, s);
  if (ctx.signal.aborted) return null;
  const session = resume ?? (d.newSession ?? randomUUID)();
  const base = receiver ? withUsageReceiver(d.claudeArgs, receiver.url, receiver.prompts) : d.claudeArgs; const args = [...(mcpConfig ? withMcpRegistry(base, mcpConfig) : base), ...(p.model ? ['--model', p.model] : []), ...(resume ? ['--resume', resume] : ['--session-id', session])];
  const until = d.clock.now().getTime() + START_TIMEOUT_MS;
  let started = await startAgent(d, s, args);
  // A pane spawned a moment ago is not at its shell prompt yet; herdr refuses `agent start` until it is.
  while ('ok' in started && !started.ok && 'paneBusy' in started) {
    if (ctx.signal.aborted) return null;
    if (d.clock.now().getTime() >= until) return { startTimedOut: `pane ${s.paneId} never reached its shell prompt within ${START_TIMEOUT_MS} ms` };
    await d.sleep(SHELL_RETRY_MS, ctx.signal);
    started = await startAgent(d, s, args);
  }
  if ('startTimedOut' in started) return started;
  // Started, or held at a dialog (herdr's agent_not_ready): either way, a dialog may stand before the prompt.
  const settled = await settleStartup(d, ctx, s, started.ok);
  if (!settled && !ctx.signal.aborted) {
    ctx.agentSession?.(session);
    s.agentSession = session;
    ctx.saveState({ ...s });
  }
  return settled;
}

/**
 * Starts of one run (issue #462): a start that times out is tried again in a new pane, after a pause
 * that grows and is spread at random, so lanes that filled at once do not start again at once.
 */
const START_ATTEMPTS = 3;
const START_PAUSES_MS = [10000, 30000];
const START_PAUSE_SPREAD = 0.5;

/** What the executor does around each start of `startInPane`. */
export interface StartHooks {
  /** The pane's environment, placed afresh for each start: the close of a failed one reaped the scratch dir, credentials too. */
  env(): Promise<Record<string, string>>;
  /** A pane just opened: the outcome that refuses it (another lane holds it), or null once the executor holds it. */
  opened(s: PaneState): ExecutionOutcome | null;
  /** A start that failed: its pane is closed. */
  close(s: PaneState): Promise<void>;
  /** Spreads the pause before a start is tried again. */
  random(): number;
  /** The agent session a parked job resumes (issue #501). */
  resume?: string;
  /** The command that restores a job's checkpoint in its new worktree before it resumes elsewhere (issue #921). */
  restore?: string;
}

/**
 * Open the job's pane in `p.cwd` and start Claude there, tried again in a new pane when the start times out
 * (issue #462): nothing of the job has run yet. The pane's state once Claude is ready, else the outcome or
 * interrupt that ends the run.
 */
export async function startInPane(d: StartDeps, ctx: ExecutionContext, p: ClaudeJobPayload, h: StartHooks): Promise<PaneState | ExecutionOutcome | Interrupt> {
  for (let attempt = 1; ; attempt++) {
    const env = await h.env(), s = await openPane(d, ctx, p.cwd, env);
    const refused = h.opened(s);
    if (refused) return refused;
    if (ctx.signal.aborted) return { interrupt: abortReason(ctx.signal) };
    const failed = await startClaude(d, ctx, s, p, h.resume, h.restore, receiverOf(env), mcpConfigPathOf(env));
    if (!failed) return ctx.signal.aborted ? { interrupt: abortReason(ctx.signal) } : s;
    await h.close(s);
    if (!('startTimedOut' in failed)) return failed;
    if (attempt >= START_ATTEMPTS) return { kind: 'failed', error: `claude did not start in ${attempt} attempts: ${failed.startTimedOut}` };
    const pause = Math.round(START_PAUSES_MS[attempt - 1]! * (1 + START_PAUSE_SPREAD * h.random()));
    ctx.progress(`claude did not start (attempt ${attempt} of ${START_ATTEMPTS}), trying again in a new pane in ${Math.round(pause / 1000)} s: ${failed.startTimedOut}`);
    await d.sleep(pause, ctx.signal);
    if (ctx.signal.aborted) return { interrupt: abortReason(ctx.signal) };
  }
}
