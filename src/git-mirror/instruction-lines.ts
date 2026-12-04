// The lines a job's push adds to persistent instruction files (issue #3176 part 10, design.md "Prompt filters"), in the
// hopper's mirror, as the shrink guard reads a push (push-lines.ts): the base branch is fetched into the mirror when it
// lacks it, the push's own pack is indexed in a quarantine, removed after, and `git diff -U0` from where the pushed commit
// leaves its base gives the added lines of each instruction file it changes. Nothing a job pushes enters the mirror.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isInstructionFile } from '../domain/instruction-files.ts';
import { githubTraffic, type GitHubTraffic } from '../github-limiter/traffic.ts';
import { parseDiff } from './diff-lines.ts';
import { BRANCH, gitEnv, mirrorPathOf, readyMirror, REPO, runGit, said, type GitRemote, type GitRun } from './mirrors.ts';
import { runGitWithInput } from './push-lines.ts';

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** The added lines of each instruction file the commit `new` of a push to `repo` changes; undefined: git cannot say. */
export type ReadInstructionLines = (repo: string, remote: () => Promise<GitRemote>, push: { base: string; new: string; pack: Buffer }) => Promise<Record<string, string[]> | undefined>;

export function createInstructionLines(o: { dir: string; log(line: string): void; traffic?: GitHubTraffic; git?: GitRun }): ReadInstructionLines {
  const traffic = o.traffic ?? githubTraffic;
  const git = o.git ?? runGit;
  return async (repo, remote, push) => {
    if (!REPO.test(repo) || repo.split('/').some((p) => p.startsWith('.')) || !BRANCH.test(push.base) || !SHA.test(push.new)) return undefined;
    const problem = (why: string): undefined => { o.log(`hopper: git mirror of ${repo}: the instruction files of a push: ${why}`); return undefined; };
    let r: GitRemote;
    try { r = await remote(); } catch (e) { return problem(`no credential to fetch with: ${(e as Error).message}`); }
    const env = gitEnv(r);
    const path = mirrorPathOf(o.dir, repo);
    const notReady = await readyMirror(git, path, r.url, env);
    if (notReady) return problem(notReady);
    const run = (args: string[], more: Record<string, string> = {}) => git(['--git-dir', path, ...args], { ...env, ...more });
    const listed = await run(['ls-remote', 'origin', `refs/heads/${push.base}`]);
    const base = listed.stdout.split(/\s/)[0] ?? '';
    if (listed.code === 0 && SHA.test(base) && (await run(['cat-file', '-e', `${base}^{commit}`])).code !== 0) {
      traffic.gitFetch(repo);
      const fetched = await run(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--filter=blob:none', 'origin', base]);
      if (fetched.code !== 0) return problem(said(fetched));
    }
    const quarantine = join(path, `hopper-quarantine-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(quarantine, 'pack'), { recursive: true, mode: 0o700 });
    const q = { GIT_OBJECT_DIRECTORY: quarantine, GIT_ALTERNATE_OBJECT_DIRECTORIES: join(path, 'objects') };
    try {
      if (push.pack.length > 0) {
        const indexed = await runGitWithInput(['--git-dir', path, 'index-pack', '--stdin', '--fix-thin'], { ...env, ...q }, push.pack);
        if (indexed.code !== 0) return problem(`index-pack: ${said(indexed)}`);
      }
      // From where the commit leaves its base; with no base on GitHub, from the empty tree: every line is added.
      let from: string;
      if (SHA.test(base)) {
        const m = await run(['merge-base', base, push.new], q);
        if (m.code !== 0) return problem(`merge-base: ${said(m)}`);
        from = m.stdout.trim();
      } else {
        const empty = await run(['hash-object', '-t', 'tree', '/dev/null'], q);
        if (empty.code !== 0) return problem(said(empty));
        from = empty.stdout.trim();
      }
      const names = await run(['diff', '--name-only', '-z', '--no-renames', from, push.new], q);
      if (names.code !== 0) return problem(`diff: ${said(names)}`);
      const files = names.stdout.split('\0').filter((f) => f !== '' && isInstructionFile(f));
      if (files.length === 0) return {};
      const d = await run(['diff', '-U0', '--no-renames', '--no-color', '--no-ext-diff', from, push.new, '--', ...files], { ...q, GIT_LITERAL_PATHSPECS: '1' });
      if (d.code !== 0) return problem(`diff: ${said(d)}`);
      const lines = parseDiff(d.stdout, files, '+');
      if (!lines) return problem('a diff the hopper cannot read');
      const out: Record<string, string[]> = {};
      for (const [file, added] of Object.entries(lines)) if (added !== 'binary') out[file] = added;
      return out;
    } finally {
      rmSync(quarantine, { recursive: true, force: true });
    }
  };
}
