// Issue #506: a job's TMPDIR held its scratch dir's full path, so a Unix socket a tool makes under it —
// Chromium's `$TMPDIR/org.chromium.Chromium.XXXXXX/SingletonSocket` — overflowed the 108 bytes a socket
// path may take, and Chromium aborted at startup in every job. A short link to the scratch dir was not enough:
// Chromium resolved it and was back at the long path. Run for real: the scratch command in a real shell, under a
// work tree as deep as a real one, then a socket bound where Chromium binds its own, at the resolved path too.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jobScratchOf, jobTmpOf, scratchCommand, TMPDIR_MAX, tmpTooLong } from '../../src/executors/herdr/start.ts';

/** Chromium's process singleton socket, under a temp dir it makes in TMPDIR (process_singleton_posix.cc). */
const SINGLETON = join('org.chromium.Chromium.a1B2c3', 'SingletonSocket');

let root: string;
let id: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jh-506-'));
  id = randomUUID();
});
afterEach(() => {
  rmSync(jobTmpOf(id), { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

describe('a job\'s TMPDIR (issue #506)', () => {
  it('is a short real directory of its own, so a Unix socket a tool binds under it fits, at its resolved path too', async () => {
    const cwd = join(root, 'home', 'someone', 'workbench', 'a-workflow-repository-with-a-long-name');
    const scratch = jobScratchOf(cwd, id);
    expect(Buffer.byteLength(join(scratch, SINGLETON))).toBeGreaterThan(107);
    expect(execFileSync('sh', ['-c', scratchCommand(cwd, id, true)], { encoding: 'utf8' })).toContain('hopper-scratch-ready');
    expect(existsSync(scratch)).toBe(true);
    const tmp = jobTmpOf(id);
    expect(lstatSync(tmp).isDirectory()).toBe(true);
    expect(lstatSync(tmp).mode & 0o777).toBe(0o700);
    expect(realpathSync(tmp).length).toBeLessThanOrEqual(TMPDIR_MAX);
    const path = join(realpathSync(tmp), SINGLETON);
    expect(Buffer.byteLength(path)).toBeLessThanOrEqual(107);
    mkdirSync(join(tmp, 'org.chromium.Chromium.a1B2c3'));
    const server = createServer();
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
    await new Promise((r) => server.close(r));
  });

  it('a job made again keeps its temp dir and what is in it', () => {
    const cwd = join(root, 'w');
    execFileSync('sh', ['-c', scratchCommand(cwd, id, true)]);
    writeFileSync(join(jobTmpOf(id), 'kept'), 'x');
    expect(execFileSync('sh', ['-c', scratchCommand(cwd, id, true)], { encoding: 'utf8' })).toContain('hopper-scratch-ready');
    expect(existsSync(join(jobTmpOf(id), 'kept'))).toBe(true);
  });

  it('replaces the temp link a job made before to its own scratch dir with a real directory', () => {
    const cwd = join(root, 'w');
    const scratch = jobScratchOf(cwd, id);
    mkdirSync(scratch, { recursive: true });
    symlinkSync(scratch, jobTmpOf(id));
    expect(execFileSync('sh', ['-c', scratchCommand(cwd, id, true)], { encoding: 'utf8' })).toContain('hopper-scratch-ready');
    expect(lstatSync(jobTmpOf(id)).isDirectory()).toBe(true);
  });

  it('a link there to anywhere else makes the scratch command say unusable, and stays', () => {
    const cwd = join(root, 'w');
    symlinkSync(root, jobTmpOf(id));
    expect(execFileSync('sh', ['-c', scratchCommand(cwd, id, true)], { encoding: 'utf8' })).toContain('hopper-scratch-unusable');
    expect(readlinkSync(jobTmpOf(id))).toBe(root);
  });

  it('warns, naming the limit, only when a TMPDIR is longer than 62 characters', () => {
    expect(jobTmpOf(randomUUID()).length).toBeLessThanOrEqual(TMPDIR_MAX);
    expect(tmpTooLong(jobTmpOf(randomUUID()))).toBeUndefined();
    const long = `/tmp/hopper-${'a'.repeat(51)}`;
    expect(tmpTooLong(long)).toContain(`is 63 characters, more than 62`);
  });

  // Issue #691: under Git for Windows (MSYS) `ln -s` copies the directory, or names it as /c/… where the work tree
  // said C:/…, so the link check failed every job on a Windows client in seconds. There the job has no temp dir
  // in /tmp: its TMPDIR is the scratch dir itself, set in the pane's shell, where Claude starts.
  it('on a Windows shell, makes no temp dir and points TMPDIR and Claude\'s temp dir at the scratch dir', () => {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho MINGW64_NT-10.0-26100\n');
    chmodSync(join(bin, 'uname'), 0o755);
    const cwd = join(root, 'w');
    const out = execFileSync('sh', ['-c', `${scratchCommand(cwd, id, true)}; printf 'tmp=%s claude=%s\\n' "$TMPDIR" "$CLAUDE_CODE_TMPDIR"`],
      { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    expect(out).toContain('hopper-scratch-ready');
    expect(out).toContain(`tmp=${jobScratchOf(cwd, id)} claude=${jobScratchOf(cwd, id)}`);
    expect(() => lstatSync(jobTmpOf(id))).toThrow();
  });
});
