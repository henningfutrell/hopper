// The workspace Claude may be trusted in with no person asked (issue #3490, design.md "Startup screens"). Claude's trust
// dialog names a linked worktree's main checkout, by its real path; so before Claude starts, the pane's own shell — on
// whichever machine the work tree is — says where Claude starts, which checkout that is a worktree of, and what that
// checkout's origin is. The hopper then trusts it only when all of it is inside the job's work tree, the origin is the
// job's repository, and that repository is one of the user's job repositories. Nothing is written to Claude's config:
// Claude itself records the trust when the dialog is answered.
import type { ExecutionContext } from '../../domain/ports.ts';
import { remoteName } from '../../domain/job-repositories.ts';
import { shellQuote } from '../ssh.ts';
import { githubUrlOf } from './job-worktree.ts';
import { awaitOnScreen } from './pane-wait.ts';
import type { ClaudeJobPayload } from './payload.ts';
import type { PaneState, StartDeps } from './start.ts';

/** What the workspace command prints, followed by a field or its outcome. */
export const WORKSPACE_MARK = 'hopper-claude-workspace-';

/** How long the shell may take to say it. */
const WORKSPACE_WAIT_MS = 10000;

/** What the shell said, real paths all: where Claude starts, the main checkout when that is a repository's top, and its origin with no sign-in. */
export interface WorkspaceSaid { here: string; main?: string; origin?: string }

/** The workspace once checked, kept in the pane's state: `remote` its repository (`remoteName`), trusted only while the user has it enabled; none: a directory of no repository with an origin. */
export interface TrustWorkspace { here: string; main?: string; remote?: string }

/**
 * Run by `sh` in the directory Claude starts in: `$1` the work tree, `$2` that directory as the hopper knows it. A
 * directory outside the work tree by its real path (a symlink that leads away), a main checkout outside it, a repository
 * whose main checkout is not known (a submodule), and a path with a control character are `outside`. The origin is the
 * configured one, before any `insteadOf`, without its scheme and sign-in, so no token is printed.
 */
const SCRIPT = [
  'say() { printf "hopper-%s-%s\\n" claude-workspace "$1"; }',
  'real() { cd "$1" 2>/dev/null && pwd -P; }',
  'inside() { case "$1" in "$t" | "$t"/*) return 0 ;; esac; return 1; }',
  't=$(real "$1"); h=$(pwd -P); m=; o=',
  'if [ -z "$t" ] || [ "$(real "$2")" != "$h" ] || ! inside "$h"; then say outside; exit 0; fi',
  'if [ "$(real "$(git rev-parse --show-toplevel 2>/dev/null || echo /)")" = "$h" ]; then'
    + ' g=$(real "$(git rev-parse --git-common-dir)");'
    + ' case "$g" in */.git) m=${g%/.git} ;; esac;'
    + ' if [ -z "$m" ] || ! inside "$m"; then say outside; exit 0; fi;'
    + ' o=$(git config --get remote.origin.url); o=${o#*://}; a=${o%%/*}; o=${a##*@}${o#"$a"}; fi',
  'case "$h$m$o" in *[[:cntrl:]]*) say outside; exit 0 ;; esac',
  'say "here:$h"; [ -z "$m" ] || say "main:$m"; [ -z "$o" ] || say "origin:$o"; say said',
].join('; ');

/** The command as one line for the pane. */
export const workspaceCommand = (workTree: string, start: string): string =>
  `sh -c ${shellQuote(SCRIPT)} hopper-claude-workspace ${shellQuote(workTree)} ${shellQuote(start)}`;

/** What the command printed on the pane's screen, `outside` when it refused; undefined until it is done. */
export function workspaceSaid(screen: string): WorkspaceSaid | 'outside' | undefined {
  const lines = screen.split('\n').map((l) => l.trim()).filter((l) => l.startsWith(WORKSPACE_MARK)).map((l) => l.slice(WORKSPACE_MARK.length));
  if (lines.at(-1) === 'outside') return 'outside';
  if (lines.at(-1) !== 'said') return undefined;
  const field = (name: string): string | undefined => lines.findLast((l) => l.startsWith(`${name}:`))?.slice(name.length + 1);
  const [here, main, origin] = [field('here'), field('main'), field('origin')];
  return here ? { here, ...(main ? { main } : {}), ...(origin ? { origin } : {}) } : undefined;
}

/**
 * The workspace when its checkout is the job's repository; for a job that names none, the repository its work tree is a
 * checkout of, or a work tree with no origin (the machine's own, which `trustWorkdir` covers). Undefined: never trusted.
 */
export function verifiedWorkspace(said: WorkspaceSaid | 'outside' | undefined, job: Pick<ClaudeJobPayload, 'repo' | 'repoUrl'>): TrustWorkspace | undefined {
  if (!said || said === 'outside') return undefined;
  const at = { here: said.here, ...(said.main ? { main: said.main } : {}) };
  const origin = said.origin ? remoteName(said.origin) : undefined;
  const own = job.repo ? remoteName(job.repoUrl ?? githubUrlOf(job.repo)) : undefined;
  if (job.repo) return own && (!said.main || origin === own) ? { ...at, remote: own } : undefined;
  if (!said.origin) return at;
  return origin ? { ...at, remote: origin } : undefined;
}

/** The pane's workspace while the hopper may trust it: checked at the start, and its repository enabled now. */
export function trustedWorkspace(d: Pick<StartDeps, 'trustWorkdir'>, ctx: Pick<ExecutionContext, 'enabledRepository'>, s: Pick<PaneState, 'workspace'>): TrustWorkspace | undefined {
  const w = d.trustWorkdir ? s.workspace : undefined;
  return w && (w.remote === undefined || ctx.enabledRepository?.(w.remote) === true) ? w : undefined;
}

/** Ask the pane's shell for the workspace and keep it in the pane's state once checked. A shell that never says it leaves the dialog to a person. */
export async function checkWorkspace(d: StartDeps, ctx: ExecutionContext, s: PaneState, p: Pick<ClaudeJobPayload, 'repo' | 'repoUrl'>): Promise<void> {
  if (!d.trustWorkdir) return;
  await d.herdr.runInPane(s.paneId, workspaceCommand(s.cwd, s.jobWorktree ?? s.cwd));
  const { found } = await awaitOnScreen(d, ctx, s.paneId, WORKSPACE_MARK, workspaceSaid, WORKSPACE_WAIT_MS);
  const workspace = verifiedWorkspace(found, p);
  if (!workspace) return;
  s.workspace = workspace;
  ctx.saveState({ ...s });
}
