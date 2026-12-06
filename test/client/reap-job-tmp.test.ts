// The job's temp dir /tmp/hopper-<job id> (issue #506), run for real: the reap removes it with the job's scratch dir, keeps
// both while a repository in it holds work no remote has, and removes the temp link a job made before only while it
// points at this scratch dir.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REAP_DONE, readReap, reapArgv } from '../../src/client/reap.ts';
import { withoutUse } from '../support/reap-said.ts';

let root: string, id: string, own: string, tmp: string;

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, {
  cwd, encoding: 'utf8',
  env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' },
});

/** A bare remote with one commit on main, and a clone of it at `dir`. */
function cloneAt(dir: string): void {
  const remote = join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const seed = mkdtempSync(join(root, 'seed-'));
  git(seed, 'init', '-q', '-b', 'main');
  writeFileSync(join(seed, 'a.txt'), 'a\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'a');
  git(seed, 'push', '-q', remote, 'main');
  git(root, 'clone', '-q', remote, dir);
}

const reap = (): string => {
  const [file, ...args] = reapArgv(id, own);
  return execFileSync(file!, args, { encoding: 'utf8', timeout: 30000 });
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jh-reap-506-'));
  id = `job-506-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  own = join(root, 'work', '.worktrees', '@scratch', id);
  tmp = `/tmp/hopper-${id}`;
  mkdirSync(own, { recursive: true });
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

describe('the reap and the job\'s temp dir (issue #506)', () => {
  it('removes the temp dir with the scratch dir, and keeps both while a repository in it holds unpushed work', () => {
    mkdirSync(tmp);
    const ahead = join(tmp, 'ahead');
    cloneAt(ahead);
    writeFileSync(join(ahead, 'b.txt'), 'b\n');
    git(ahead, 'add', '.');
    git(ahead, 'commit', '-q', '-m', 'b');
    expect(readReap(reap())?.kept).toEqual([ahead]);
    expect(existsSync(ahead)).toBe(true);
    expect(existsSync(own)).toBe(true);
    git(ahead, 'push', '-q', 'origin', 'HEAD:main');
    writeFileSync(join(tmp, 'tmp.txt'), 'x');
    expect(withoutUse(readReap(reap()))).toEqual({ kept: [] });
    expect(existsSync(tmp)).toBe(false);
    expect(existsSync(own)).toBe(false);
  });

  it('removes the temp link a job made before to its scratch dir, never a link that points elsewhere', () => {
    symlinkSync(own, tmp);
    expect(reap()).toContain(REAP_DONE);
    expect(() => lstatSync(tmp)).toThrow();
    symlinkSync(root, tmp);
    mkdirSync(own, { recursive: true });
    expect(reap()).toContain(REAP_DONE);
    expect(lstatSync(tmp).isSymbolicLink()).toBe(true);
    expect(existsSync(root)).toBe(true);
  });
});
