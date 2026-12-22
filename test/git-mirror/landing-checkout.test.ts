// The checkout an index refresh runs on (issue #3456 part 4, src/git-mirror/landing-checkout.ts). Real git and tar: the
// landing branch's tip with no fetch, that one commit with its `.git`, and no credential in what the box gets.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLandingCheckouts } from '../../src/git-mirror/landing-checkout.ts';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const git = (dir: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim();

function origin() {
  const root = mkdtempSync(join(tmpdir(), 'landing-checkout-'));
  roots.push(root);
  const work = join(root, 'origin');
  mkdirSync(work);
  git(work, 'init', '--quiet', '-b', 'main');
  const commit = (text: string) => { writeFileSync(join(work, 'a.txt'), text); git(work, 'add', '.'); git(work, 'commit', '--quiet', '-m', text); return git(work, 'rev-parse', 'HEAD'); };
  const main = commit('one');
  git(work, 'checkout', '--quiet', '-b', 'dev');
  return { root, main, dev: commit('two'), remote: async () => ({ url: `file://${work}`, token: 'ghs_secret-token' }) };
}

describe('the checkout of a landing commit (issue #3456)', () => {
  it('says the tip of the landing branch, or of the default branch', async () => {
    const o = origin(), c = createLandingCheckouts();
    expect(await c.tip('acme/app', o.remote, 'main')).toEqual({ commit: o.main });
    expect(await c.tip('acme/app', o.remote)).toEqual({ commit: o.dev }); // what the origin's HEAD names
    expect(await c.tip('acme/app', o.remote, 'gone')).toEqual({ problem: 'acme/app has no branch gone' });
    expect(await c.tip('acme/app', o.remote, '--upload-pack=x')).toHaveProperty('problem');
    const no = await c.tip('acme/app', async () => ({ url: `file://${o.root}/none`, token: 'ghs_secret-token' }));
    expect(no).toHaveProperty('problem');
    expect(JSON.stringify(no)).not.toContain('ghs_secret-token');
  });

  it('writes that commit as a tar a box can use git in, with no credential', async () => {
    const o = origin(), dir = join(o.root, 'run'), file = join(dir, 'inputs.tar'), out = join(o.root, 'out');
    mkdirSync(dir); mkdirSync(out);
    expect(await createLandingCheckouts().tar('acme/app', o.remote, o.main, dir, file, new AbortController().signal)).toBeUndefined();
    execFileSync('tar', ['-xf', file, '-C', out]);
    expect(readFileSync(join(out, 'a.txt'), 'utf8')).toBe('one');
    expect(git(out, 'rev-parse', 'HEAD')).toBe(o.main);
    expect(git(out, 'remote', 'get-url', 'origin')).toBe((await o.remote()).url);
    expect(git(out, 'status', '--porcelain')).toBe('');
    expect(readFileSync(file).includes('ghs_secret-token')).toBe(false);
    expect(existsSync(join(dir, 'checkout'))).toBe(false);
  });

  it('says why a commit cannot be checked out', async () => {
    const o = origin(), dir = join(o.root, 'run');
    mkdirSync(dir);
    expect(await createLandingCheckouts().tar('acme/app', o.remote, '0'.repeat(40), dir, join(dir, 'inputs.tar'), new AbortController().signal)).toHaveProperty('problem');
  });
});
