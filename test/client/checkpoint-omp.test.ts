import { execFile, execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkpointArgv, checkpointOf, readCheckpoint, restoreArgv } from '../../src/client/checkpoint.ts';
import { localShell } from '../../src/executors/machine-shell.ts';

const JOB = 'job-omp-checkpoint';
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const FILE = `2026-12-31T17-38-11-967Z_${SESSION}.jsonl`;
const ENV = { GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
const OMP_SESSION = `${JSON.stringify({ type: 'session', version: 3, id: SESSION, timestamp: '2026-12-31T17:38:11.967Z', cwd: '/old/worktree' })}\n${JSON.stringify({ type: 'message', id: 'message1', parentId: null, timestamp: '2026-12-31T17:38:12.000Z', message: { role: 'user', content: [{ type: 'text', text: 'keep the omp conversation' }], timestamp: 1798738692000 } })}\n`;
let root: string;
let remote: string;
let server: Server | undefined;

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...ENV } }).trim();
function run(argv: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  execFile(argv[0]!, argv.slice(1), { cwd, env: { ...process.env, ...ENV, PI_CODING_AGENT_DIR: '', CLAUDE_CONFIG_DIR: '', ...env }, encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(stdout));
  return promise;
}

function clone(machine: string): string {
  const path = join(root, machine, '.worktrees', 'repo', JOB);
  mkdirSync(join(path, '..'), { recursive: true });
  git(root, 'clone', '-q', remote, path);
  return path;
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'checkpoint-omp-')));
  remote = join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const seed = join(root, 'seed');
  mkdirSync(seed);
  git(seed, 'init', '-q', '-b', 'main');
  writeFileSync(join(seed, 'work.txt'), 'base\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'base');
  git(seed, 'push', '-q', remote, 'main');
});

afterEach(async () => {
  if (server) {
    const { promise, resolve } = Promise.withResolvers<void>();
    server.close(() => resolve());
    await promise;
  }
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

function sessionAt(agentDir: string, text = OMP_SESSION): string {
  const dir = join(agentDir, 'sessions', '--old-worktree--');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, FILE);
  writeFileSync(path, text);
  return path;
}

async function serve(patch: Buffer, session: Buffer): Promise<{ url: string; tokenFile: string }> {
  const tokenFile = join(root, 'checkpoint-token');
  writeFileSync(tokenFile, 'checkpoint-test-token');
  server = createServer((request, response) => {
    if (request.headers.authorization !== 'Bearer checkpoint-test-token') return void response.writeHead(401).end();
    if (request.url === '/job/checkpoint/patch') return void response.end(patch);
    if (request.url === '/job/checkpoint/session') return void response.end(session);
    response.writeHead(404).end();
  });
  const { promise, resolve } = Promise.withResolvers<void>();
  server.listen(0, '127.0.0.1', () => resolve());
  await promise;
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no loopback listener');
  return { url: `http://127.0.0.1:${address.port}`, tokenFile };
}

describe('omp checkpoint sessions', () => {
  it.each([false, true])('captures timestamped omp sessions and the work patch, with custom agent dir %s', async (custom) => {
    const worktree = clone('one');
    const home = join(root, 'home');
    const agent = custom ? join(root, 'custom agent') : join(home, '.omp', 'agent');
    sessionAt(agent);
    const claude = join(home, '.claude', 'projects', 'another-project');
    mkdirSync(claude, { recursive: true });
    writeFileSync(join(claude, `${SESSION}.jsonl`), 'must not capture Claude');
    writeFileSync(join(worktree, 'work.txt'), 'base\nomp change\n');
    const env = { HOME: home, ...(custom ? { PI_CODING_AGENT_DIR: agent } : {}) };
    const read = readCheckpoint(await run(checkpointArgv(JOB, worktree, SESSION, undefined, 'omp'), worktree, env));
    if (!read || !('taken' in read)) throw new Error('checkpoint was not captured');
    expect(gunzipSync(read.taken.patch).toString()).toContain('+omp change');
    expect(gunzipSync(read.taken.session!).toString()).toBe(OMP_SESSION);
    expect(readFileSync(join(worktree, 'work.txt'), 'utf8')).toBe('base\nomp change\n');
    expect(readFileSync(join(claude, `${SESSION}.jsonl`), 'utf8')).toBe('must not capture Claude');
  });

  it('does not attach a Claude session with the same id when omp has no saved session', async () => {
    const worktree = clone('one');
    const home = join(root, 'home');
    const claude = join(home, '.claude', 'projects', 'another-project');
    mkdirSync(claude, { recursive: true });
    writeFileSync(join(claude, `${SESSION}.jsonl`), 'Claude only');
    const read = readCheckpoint(await run(checkpointArgv(JOB, worktree, SESSION, undefined, 'omp'), worktree, { HOME: home }));
    expect(read).toMatchObject({ taken: { patch: expect.any(Buffer) } });
    if (!read || !('taken' in read)) throw new Error('checkpoint was not captured');
    expect(read.taken.session).toBeUndefined();
  });

  it('keeps the Claude default when both harnesses have that id', async () => {
    const worktree = clone('one');
    const home = join(root, 'home');
    sessionAt(join(home, '.omp', 'agent'));
    const claude = join(home, '.claude', 'projects', 'project');
    mkdirSync(claude, { recursive: true });
    writeFileSync(join(claude, `${SESSION}.jsonl`), 'the Claude session');
    const read = readCheckpoint(await run(checkpointArgv(JOB, worktree, SESSION), worktree, { HOME: home }));
    if (!read || !('taken' in read)) throw new Error('checkpoint was not captured');
    expect(gunzipSync(read.taken.session!).toString()).toBe('the Claude session');
  });

  it('passes omp kind through the real local machine-shell capture', async () => {
    const worktree = clone('one');
    const home = join(root, 'shell-home');
    const agent = join(root, 'shell-agent');
    sessionAt(agent);
    const shell = localShell({ HOME: home, PI_CODING_AGENT_DIR: agent });
    const read = await shell.checkpoint!(JOB, worktree, SESSION, 'omp');
    if (!('taken' in read)) throw new Error('checkpoint was not captured');
    expect(gunzipSync(read.taken.session!).toString()).toBe(OMP_SESSION);
  });

  it('validates the client checkpoint kind without changing old callers', () => {
    const body = { jobId: JOB, worktree: `/work/.worktrees/repo/${JOB}`, session: SESSION };
    expect(checkpointOf({ ...body, kind: 'omp' })).toEqual(checkpointArgv(JOB, body.worktree, SESSION, undefined, 'omp'));
    expect(checkpointOf(body)).toEqual(checkpointArgv(JOB, body.worktree, SESSION));
    expect(checkpointOf({ ...body, kind: 'unknown' })).toBe('kind must be claude or omp');
  });

  it.each([false, true])('restores the patch and omp session into the current worktree lookup directory, custom dir %s', async (custom) => {
    const first = clone('one');
    const oldHome = join(root, 'old-home');
    sessionAt(join(oldHome, '.omp', 'agent'));
    writeFileSync(join(first, 'work.txt'), 'base\nrestored omp work\n');
    const read = readCheckpoint(await run(checkpointArgv(JOB, first, SESSION, undefined, 'omp'), first, { HOME: oldHome }));
    if (!read || !('taken' in read)) throw new Error('checkpoint was not captured');
    const k = read.taken;
    const { url, tokenFile } = await serve(gunzipSync(k.patch), gunzipSync(k.session!));
    const second = clone('two');
    const home = join(root, 'new-home');
    const agent = custom ? join(root, 'custom restored agent') : join(home, '.omp', 'agent');
    const out = await run(restoreArgv({ base: k.base, session: SESSION, hasSession: true, kind: 'omp' }), second,
      { HOME: home, ...(custom ? { PI_CODING_AGENT_DIR: agent } : {}), HOPPER_URL: url, HOPPER_TOKEN_FILE: tokenFile });
    expect(out.trim()).toBe('restored');
    expect(readFileSync(join(second, 'work.txt'), 'utf8')).toBe('base\nrestored omp work\n');
    const encoded = `--${realpathSync(second).replace(/^[/\\]+/, '').replace(/[/\\:]/g, '-')}--`;
    expect(readFileSync(join(agent, 'sessions', encoded, `1970-01-01T00-00-00-000Z_${SESSION}.jsonl`), 'utf8')).toBe(OMP_SESSION);
    expect(existsSync(join(home, '.claude'))).toBe(false);
    const again = readCheckpoint(await run(checkpointArgv(JOB, second, SESSION, undefined, 'omp'), second, { HOME: home, ...(custom ? { PI_CODING_AGENT_DIR: agent } : {}) }));
    if (!again || !('taken' in again)) throw new Error('restored session cannot be captured');
    expect(gunzipSync(again.taken.session!).toString()).toBe(OMP_SESSION);
  });

  it('keeps a newer local omp session and local edits when restoring a job already present', async () => {
    const worktree = clone('one');
    const home = join(root, 'home');
    const agent = join(home, '.omp', 'agent');
    const encoded = `--${realpathSync(worktree).replace(/^[/\\]+/, '').replace(/[/\\:]/g, '-')}--`;
    const dir = join(agent, 'sessions', encoded);
    mkdirSync(dir, { recursive: true });
    const saved = join(dir, FILE);
    writeFileSync(saved, 'newer session on this machine');
    writeFileSync(join(worktree, 'work.txt'), 'local work must stay\n');
    const { url, tokenFile } = await serve(Buffer.alloc(0), Buffer.from(OMP_SESSION));
    const out = await run(restoreArgv({ base: git(worktree, 'rev-parse', 'HEAD'), session: SESSION, hasSession: true, kind: 'omp' }), worktree,
      { HOME: home, HOPPER_URL: url, HOPPER_TOKEN_FILE: tokenFile });
    expect(out.trim()).toBe('kept');
    expect(readFileSync(saved, 'utf8')).toBe('newer session on this machine');
    expect(readFileSync(join(worktree, 'work.txt'), 'utf8')).toBe('local work must stay\n');
    expect(existsSync(join(dir, `1970-01-01T00-00-00-000Z_${SESSION}.jsonl`))).toBe(false);
  });
});
