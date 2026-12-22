// A fresh checkout of a repository's landing commit (issue #3456, design.md "Shared tools attached to jobs"), for the refresh
// of a shared index: the newest commit of its landing branch, asked of the remote with no fetch, and that one commit checked
// out in a directory of its own, `.git` included, as a tar. The credential is in git's environment only, never in the
// checkout's config, so the box that gets the tar holds none. No hook runs, and no large file (LFS) is fetched.
import { execFile } from 'node:child_process';
import { rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { githubTraffic, type GitHubTraffic } from '../github-limiter/traffic.ts';
import { BRANCH, gitEnv, REPO, said, type GitRemote } from './mirrors.ts';

const TIP_MS = 60_000;
const CHECKOUT_MS = 10 * 60_000;
/** The most a checkout's tar may hold: a copy into a box takes no more in its time (src/sandbox/copy-in.ts). */
export const CHECKOUT_MAX_BYTES = 1024 ** 3;

export interface LandingCheckouts {
  /** The newest commit of `branch` of `repo`; no branch named: its default branch. */
  tip(repo: string, remote: () => Promise<GitRemote>, branch?: string): Promise<{ commit: string } | { problem: string }>;
  /** Writes the checkout of `commit` to `file`, a tar; `dir`: a directory of the run's own. Undefined: written. */
  tar(repo: string, remote: () => Promise<GitRemote>, commit: string, dir: string, file: string, signal: AbortSignal): Promise<{ problem: string } | undefined>;
}

function command(file: string, args: string[], env: Record<string, string>, timeout: number, signal?: AbortSignal): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { env: { ...process.env, ...env }, timeout, maxBuffer: 16 * 1024 * 1024, ...(signal ? { signal } : {}) }, (e, stdout, stderr) => {
      const code = e ? (typeof e.code === 'number' ? e.code : -1) : 0;
      resolve({ code, stdout, stderr: stderr || (e && code === -1 ? (e.killed ? `${file} did not end in ${timeout / 1000} s` : e.message) : '') });
    });
  });
}

export function createLandingCheckouts(o: { traffic?: GitHubTraffic } = {}): LandingCheckouts {
  const traffic = o.traffic ?? githubTraffic;
  return {
    async tip(repo, remote, branch) {
      if (!REPO.test(repo) || (branch !== undefined && !BRANCH.test(branch))) return { problem: `${repo} at ${branch ?? 'its default branch'}: not a name git may take` };
      try {
        const r = await remote(), ref = branch === undefined ? 'HEAD' : `refs/heads/${branch}`;
        const listed = await command('git', ['ls-remote', r.url, ref], gitEnv(r), TIP_MS);
        if (listed.code !== 0) return { problem: said(listed) };
        const commit = /^([0-9a-f]{40,64})\t/.exec(listed.stdout)?.[1];
        return commit ? { commit } : { problem: `${repo} has no ${branch === undefined ? 'default branch' : `branch ${branch}`}` };
      } catch (e) { return { problem: (e as Error).message }; }
    },
    async tar(repo, remote, commit, dir, file, signal) {
      const path = join(dir, 'checkout');
      try {
        const r = await remote(), env = { ...gitEnv(r), GIT_LFS_SKIP_SMUDGE: '1' };
        traffic.gitFetch(repo);
        const steps: [string, string[]][] = [
          ['git', ['init', '--quiet', path]],
          ['git', ['-C', path, 'remote', 'add', 'origin', r.url]],
          ['git', ['-C', path, 'fetch', '--quiet', '--no-tags', '--depth=1', 'origin', commit]],
          ['git', ['-C', path, '-c', 'core.hooksPath=/dev/null', 'checkout', '--quiet', '--detach', commit]],
          ['tar', ['-cf', file, '-C', path, '.']],
        ];
        for (const [name, args] of steps) {
          const out = await command(name, args, env, CHECKOUT_MS, signal);
          if (out.code !== 0) return { problem: said(out) };
        }
        const { size } = statSync(file);
        return size > CHECKOUT_MAX_BYTES ? { problem: `the checkout of ${repo} holds ${size} bytes: at most ${CHECKOUT_MAX_BYTES}` } : undefined;
      } catch (e) {
        return { problem: (e as Error).message };
      } finally {
        rmSync(path, { recursive: true, force: true });
      }
    },
  };
}
