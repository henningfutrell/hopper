// Claude's trust dialog at a workspace the hopper made for a job repository (issue #3490): the pane's shell says, over
// real git and by real paths, where Claude starts and which checkout and repository that is; the hopper answers each
// form of the dialog only when it names that workspace and the repository is one of the user's job repositories. Any
// other is asked of a person. Claude's own config, when there is one, is never written.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Job, JobSourceRef } from '../../src/domain/types.ts';
import { seedClaudeConfigCommand } from '../../src/executors/herdr/claude-config.ts';
import { folderTrustDialog, repositoryTrustDialog } from '../../src/executors/herdr/fake-screens.ts';
import { isTrustDialog } from '../../src/executors/herdr/trust-dialog.ts';
import { selectKeys } from '../../src/executors/herdr/select-dialog.ts';
import { notSignedIn, startupStep } from '../../src/executors/herdr/startup-screens.ts';
import { verifiedWorkspace, workspaceCommand, workspaceSaid } from '../../src/executors/herdr/trust-workspace.ts';
import { CWD, JOB_ID, contextFor, jobWith, setup } from './support.ts';
import { GIT_ENV, git } from './job-worktree-support.ts';

const DONE = { output: ['● Wrote hello.txt.', '  HOPPER_DONE'] };
const REPO = 'acme/widget';
const MAIN = `${CWD}/workspace/widget`;
const JOB_TREE = `${CWD}/.worktrees/widget/${JOB_ID}`;
const roots: string[] = [];
const root = (): string => { const r = realpathSync(mkdtempSync(join(tmpdir(), 'jh-trust-'))); roots.push(r); return r; };
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

describe('the forms of Claude\'s trust dialog', () => {
  const text = (l: string[]): string => l.join('\n');

  it('"Trust this repository?" names the main checkout and the worktree it was opened from', () => {
    const screen = text(repositoryTrustDialog(MAIN, JOB_TREE));
    expect(isTrustDialog(screen, JOB_TREE, MAIN)).toBe(true);
    expect(isTrustDialog(screen, JOB_TREE)).toBe(false);
    expect(isTrustDialog(screen, `${JOB_TREE}x`, MAIN)).toBe(false);
    expect(isTrustDialog(screen, JOB_TREE, '/srv/other')).toBe(false);
  });

  it('"Trust this repository?" with no worktree named (Claude in a subdirectory) is not the job\'s', () => {
    expect(isTrustDialog(text(repositoryTrustDialog(MAIN)), JOB_TREE, MAIN)).toBe(false);
  });

  it('a worktree inside its main checkout: Claude names the checkout only', () => {
    expect(isTrustDialog(text(repositoryTrustDialog(CWD)), `${CWD}/.worktrees/jh-work/${JOB_ID}`, CWD)).toBe(true);
    expect(isTrustDialog(text(repositoryTrustDialog('/tmp/jh')), `${CWD}/.worktrees/jh-work/${JOB_ID}`, CWD)).toBe(false);
  });

  it('a prompt that says Claude is not signed in, in lower case too', () => {
    expect(notSignedIn('  ⏵⏵ bypass permissions on   Not logged in · run /login')).toBe(true);
  });

  it('"Trust this folder?" names the directory Claude starts in', () => {
    expect(isTrustDialog(text(folderTrustDialog(CWD)), CWD)).toBe(true);
    expect(isTrustDialog(text(folderTrustDialog(`${CWD}/sub`)), CWD)).toBe(false);
  });

  it('reads the paths of a narrow pane, wrapped mid-word behind a bar', () => {
    const screen = ['─'.repeat(60), ' Trust this repository?', '', ' │ /tmp/jh-work/works', ' │ pace/widget', ' │ Opened from /tmp/jh-work/.worktrees/wid',
      ` │ get/${JOB_ID}`, '', ' Files here can run code without asking. Learn more', '', ' ❯ No, exit', '   Yes, I trust this repository', '', ' enter to confirm · esc to cancel'].join('\n');
    expect(isTrustDialog(screen, JOB_TREE, MAIN)).toBe(true);
  });

  it('a dialog that also trusts the home folder is never the job\'s', () => {
    const screen = text(repositoryTrustDialog(MAIN, JOB_TREE)).replace('Trust this repository?', 'Trust this repository and your home folder?').replace('I trust this repository', 'I trust this repository and my home folder');
    expect(isTrustDialog(screen, JOB_TREE, MAIN)).toBe(false);
  });

  it('its key hints in lower case still make it a select a person answers by number', () => {
    expect(selectKeys(text(repositoryTrustDialog(MAIN, JOB_TREE)), '2')).toEqual({ keys: ['down', 'enter'], option: 2 });
  });

  it('with no verified workspace the hopper asks', () => {
    const policy = { cwd: JOB_TREE, trustWorkdir: true, yolo: true, unattended: true };
    expect(startupStep(text(repositoryTrustDialog(MAIN, JOB_TREE)), policy)).toHaveProperty('ask');
    expect(startupStep(text(repositoryTrustDialog(MAIN, JOB_TREE)), { ...policy, workspace: { here: JOB_TREE, main: MAIN } })).toEqual({ keys: ['down', 'enter'], did: `trusted workdir ${JOB_TREE}` });
  });
});

describe('the workspace as the pane\'s shell says it, over real git', () => {
  /** A work tree with a checkout of `url` in its workspace, and a linked worktree of it. */
  function workspace(url = `https://github.com/${REPO}.git`): { tree: string; main: string; job: string } {
    const tree = join(root(), 'tree'), main = join(tree, 'workspace', 'widget'), job = join(tree, '.worktrees', 'widget', JOB_ID);
    mkdirSync(main, { recursive: true });
    git(main, 'init', '--quiet', '--initial-branch=main');
    git(main, 'commit', '--quiet', '--allow-empty', '-m', 'one');
    git(main, 'remote', 'add', 'origin', url);
    git(main, 'worktree', 'add', '--quiet', '--detach', job);
    return { tree, main, job };
  }
  const said = (tree: string, start: string, cwd = start) => {
    const r = spawnSync('sh', ['-c', workspaceCommand(tree, start)], { cwd, env: GIT_ENV, encoding: 'utf8' });
    return workspaceSaid(r.stdout);
  };

  it('a linked worktree: its real path, its main checkout and its repository', () => {
    const w = workspace();
    const found = said(w.tree, w.job);
    expect(found).toEqual({ here: w.job, main: w.main, origin: `github.com/${REPO}.git` });
    expect(verifiedWorkspace(found, { repo: REPO })).toEqual({ here: w.job, main: w.main, remote: `github.com/${REPO}` });
    expect(verifiedWorkspace(found, { repo: 'ACME/Widget' })).toBeDefined();
  });

  it.each(['git@github.com:acme/widget.git', 'ssh://git@ssh.github.com:443/acme/widget.git', 'https://someone:sekret@github.com/acme/widget'])('the origin %s is the repository, its sign-in never printed', (url) => {
    const w = workspace(url);
    const found = said(w.tree, w.job);
    expect(JSON.stringify(found)).not.toContain('sekret');
    expect(verifiedWorkspace(found, { repo: REPO })).toBeDefined();
  });

  it.each(['https://github.com/acme/other.git', 'https://evil.example/acme/widget.git', 'https://evil.example/x@github.com/acme/widget.git', 'https://github.com/x/acme/widget.git'])('the origin %s is not the job\'s repository', (url) => {
    const w = workspace(url);
    expect(verifiedWorkspace(said(w.tree, w.job), { repo: REPO })).toBeUndefined();
  });

  it('a GitLab project is matched on its own host', () => {
    const w = workspace('https://gitlab.example/acme/widget.git');
    expect(verifiedWorkspace(said(w.tree, w.job), { repo: REPO, repoUrl: 'https://gitlab.example/acme/widget.git' })).toMatchObject({ remote: `gitlab.example/${REPO}` });
    expect(verifiedWorkspace(said(w.tree, w.job), { repo: REPO })).toBeUndefined();
  });

  it('a job with no repository: the one its work tree is a checkout of', () => {
    const w = workspace();
    expect(verifiedWorkspace(said(w.main, w.main), {})).toEqual({ here: w.main, main: w.main, remote: `github.com/${REPO}` });
  });

  it('a plain directory has no checkout', () => {
    const tree = root();
    expect(said(tree, tree)).toEqual({ here: tree });
    expect(verifiedWorkspace(said(tree, tree), {})).toEqual({ here: tree });
  });

  it('a worktree that a symlink puts outside the work tree is refused', () => {
    const w = workspace(), away = workspace();
    rmSync(join(w.tree, '.worktrees'), { recursive: true });
    symlinkSync(join(away.tree, '.worktrees'), join(w.tree, '.worktrees'));
    expect(said(w.tree, w.job)).toBe('outside');
  });

  it('a worktree whose main checkout is outside the work tree is refused', () => {
    const w = workspace(), tree = root(), job = join(tree, 'job');
    git(w.main, 'worktree', 'add', '--quiet', '--detach', job);
    expect(said(tree, job)).toBe('outside');
  });

  it('a shell that is not where Claude should start is refused', () => {
    const w = workspace();
    expect(said(w.tree, w.job, w.main)).toBe('outside');
  });

  it('a work tree reached by a symlink is read by its real path', () => {
    const w = workspace(), link = join(root(), 'link');
    symlinkSync(w.tree, link);
    expect(said(link, w.job.replace(w.tree, link))).toMatchObject({ here: w.job, main: w.main });
  });
});

describe('herdr-claude executor: trust at start (issue #3490)', () => {
  const sourced = (extra: Partial<Job> = {}): Job => jobWith({ prompt: 'go' }, { source: { kind: 'github-issues', repo: REPO, number: 1, url: `https://github.com/${REPO}/issues/1` } as unknown as JobSourceRef, ...extra });
  const enabled = (names: string[]) => (remote: string): boolean => names.some((n) => remote === `github.com/${n}`);
  const ON = { jobWorktrees: true, unattended: true };
  const down = (keys: { keys: string[] }[]): number => keys.filter((k) => k.keys.includes('down')).length;

  it('no config: seeded with the trust, no dialog answered', async () => {
    const { herdr, executor } = setup({ claudeConfig: 'absent', trustDialogFor: MAIN, trustDialogFrom: JOB_TREE, turns: [DONE] }, ON);
    const { ctx } = contextFor(sourced());
    expect((await executor.run({ ...ctx, enabledRepository: enabled([REPO]) })).kind).toBe('finished');
    expect(herdr.seeds).toEqual([[CWD, '1', '1']]);
    expect(down(herdr.keys)).toBe(0);
  });

  it('a config without the repository: the dialog that names the main checkout is answered', async () => {
    const { herdr, executor } = setup({ trustDialogFor: MAIN, trustDialogFrom: JOB_TREE, turns: [DONE] }, ON);
    const { ctx, progress } = contextFor(sourced());
    expect((await executor.run({ ...ctx, enabledRepository: enabled([REPO]) })).kind).toBe('finished');
    expect(down(herdr.keys)).toBe(1);
    expect(progress.map((p) => p.message)).toContain(`trusted workdir ${JOB_TREE}`);
  });

  it('a resumed job: the dialog is answered again in its new pane', async () => {
    const { herdr, executor } = setup({ trustDialogFor: MAIN, trustDialogFrom: JOB_TREE, turns: [{ output: ['● Which?', '  HOPPER_QUESTION'] }, DONE] }, ON);
    const first = contextFor(sourced());
    expect((await executor.run({ ...first.ctx, enabledRepository: enabled([REPO]) })).kind).toBe('question');
    await executor.park!(sourced({ executorState: first.saved.at(-1)! }));
    const parked = { at: '', reason: 'person' } as unknown as NonNullable<Job['parked']>;
    const again = contextFor(sourced({ executorState: first.saved.at(-1)!, agentSession: first.sessions.at(-1)!, parked }));
    expect((await executor.resume!({ ...again.ctx, enabledRepository: enabled([REPO]) }, 'this one')).kind).toBe('finished');
    expect(herdr.agentStarts.at(-1)!.args).toContain('--resume');
    expect(down(herdr.keys)).toBe(2);
  });

  it.each([
    ['the repository is not enabled', { trustDialogFor: MAIN, trustDialogFrom: JOB_TREE }, [] as string[]],
    ['the dialog names another checkout', { trustDialogFor: '/srv/other', trustDialogFrom: JOB_TREE }, [REPO]],
    ['the dialog was opened from elsewhere', { trustDialogFor: MAIN, trustDialogFrom: '/srv/other' }, [REPO]],
    ['the shell says the workspace is outside the work tree', { trustDialogFor: MAIN, trustDialogFrom: JOB_TREE, workspaceOutside: true }, [REPO]],
  ])('%s: asked of a person, nothing pressed', async (_name, screens, repos) => {
    const { herdr, executor } = setup({ ...screens, turns: [DONE] }, ON);
    const { ctx } = contextFor(sourced());
    const out = await executor.run({ ...ctx, enabledRepository: enabled(repos) });
    expect(out.kind === 'question' && out.question.text).toContain('Trust this repository?');
    expect(out.kind === 'question' && out.question.text).toContain('2. Yes, I trust this repository');
    expect(down(herdr.keys)).toBe(0);
    expect(herdr.prompts).toEqual([]);
  });

  it('a repository that is not enabled is never trusted by the seed', async () => {
    const { herdr, executor } = setup({ claudeConfig: 'absent', turns: [DONE] }, ON);
    const { ctx } = contextFor(sourced());
    await executor.run({ ...ctx, enabledRepository: enabled([]) });
    expect(herdr.seeds).toEqual([[CWD, '0', '1']]);
  });
});

describe('Claude\'s own config, run by a real shell', () => {
  const seed = (home: string, tree: string) => spawn('sh', ['-c', seedClaudeConfigCommand(tree, true, true)], { cwd: tree, env: { PATH: process.env.PATH, HOME: home } });

  it('one that exists stays as it is, byte for byte, with its mode', () => {
    const home = root(), file = join(home, '.claude.json');
    writeFileSync(file, '{"theme":"light","projects":{"/mine":{"hasTrustDialogAccepted":true}}}\n');
    chmodSync(file, 0o640);
    const before = readFileSync(file);
    const r = spawnSync('sh', ['-c', seedClaudeConfigCommand(home, true, true)], { cwd: home, env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' });
    expect(r.stdout.trim()).toBe('hopper-claude-config-kept');
    expect(readFileSync(file)).toEqual(before);
    expect(statSync(file).mode & 0o777).toBe(0o640);
  });

  it('jobs that start at once in a fresh home: one writes it, whole, and the others keep it', async () => {
    const home = root(), tree = root();
    const outs = await Promise.all(Array.from({ length: 8 }, () => new Promise<string>((done) => {
      const p = seed(home, tree);
      let out = '';
      p.stdout.on('data', (b: Buffer) => { out += b.toString(); });
      p.on('close', () => done(out.trim()));
    })));
    expect(outs.filter((o) => o === 'hopper-claude-config-seeded')).toHaveLength(1);
    expect(existsSync(join(home, '.claude.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8'))).toMatchObject({ projects: { [tree]: { hasTrustDialogAccepted: true } } });
  });
});
