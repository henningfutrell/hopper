// Issue #142: a job can run in Cursor's agent, not only in Claude Code. The cursor-agent executor runs
// Cursor's CLI agent in print mode on the job's machine — this one, or an ssh target — in the job's
// work tree, and reads the hopper protocol's marker from its answer: done, a question (answered by
// resuming the same Cursor chat), or failed (design.md "Cursor executor"). `cursor-agent` and ssh are
// stand-ins; the ssh one hands the command to a local shell.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ExecutionContext } from '../../src/domain/ports.ts';
import type { Job, MachineSnapshot } from '../../src/domain/types.ts';
import type { SessionTokenUse } from '../../src/domain/token-usage.ts';
import type { Harness } from '../../src/domain/usage-events.ts';
import { createPrintAgentExecutor } from '../../src/executors/index.ts';
import { STATUS_NOTE_NUDGE } from '../../src/executors/herdr/index.ts';
import { testSshAuth } from '../support/ssh.ts';
import { useStandInPodman } from '../support/stand-in-podman.ts';

const FAKE_CURSOR = join(import.meta.dirname, 'fake-cursor-agent.mjs');
const FAKE_SSH = join(import.meta.dirname, '..', 'herdr', 'fake-ssh-bin.mjs');
const HERE: MachineSnapshot = { id: 'local', label: 'here', maxLanes: 1, online: true, executors: ['cursor'] };
const LAPTOP: MachineSnapshot = { ...HERE, id: 'laptop', ssh: 'laptop' };
let dir: string;
let work: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'jh-cursor-'));
  useStandInPodman(dir);
  work = join(dir, 'work');
  process.env.FAKE_CURSOR_DIR = dir;
  process.env.FAKE_HERDR_DIR = dir;
  // A job's credential reaches the agent only from the hopper, never from the environment the tests run in.
  delete process.env.HOPPER_URL;
});
// A process a test started (the stand-in podman's socket service, a fake agent) can still write in dir as it ends:
// retry a removal that finds the dir not empty (ENOTEMPTY).
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
beforeEach(() => {
  delete process.env.FAKE_CURSOR_MODE;
  delete process.env.FAKE_CURSOR_REPLIES;
  delete process.env.FAKE_CURSOR_USAGE;
  delete process.env.FAKE_CURSOR_CALLS;
  rmSync(join(dir, 'cursor-calls.jsonl'), { force: true });
});

// Its own per run: the job's TMPDIR is a link in /tmp named for the job id (issue #506), and runs share /tmp.
const ID = `job-cursor-${process.pid}`;

interface Call { argv: string[]; cwd: string; env: Record<string, string | undefined> }
const calls = (): Call[] => readFileSync(join(dir, 'cursor-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Call);
const reply = (text: string) => { process.env.FAKE_CURSOR_REPLY = text; };

function ctxFor(payload: Record<string, unknown>, machine: MachineSnapshot, o: { state?: Record<string, unknown>; signal?: AbortSignal } = {}) {
  const saved: Record<string, unknown>[] = [];
  const tokens: { session: string; use: SessionTokenUse; harness?: Harness | undefined }[] = [];
  const workTrees: string[] = [];
  const job: Job = {
    id: ID, spec: { executor: 'cursor', payload, machineId: machine.id }, priority: 50, status: 'running', approved: false,
    createdAt: '', updatedAt: '', attempts: 1, ...(o.state ? { executorState: o.state } : {}),
  };
  const ctx: ExecutionContext = {
    job, laneId: `${machine.id}/lane-1`, machine, signal: o.signal ?? new AbortController().signal, progress() {}, saveState: (s) => { saved.push(s); },
    workTree: (path) => { workTrees.push(path); }, tokenUse: (session, use, harness) => { tokens.push({ session, use, harness }); },
  };
  return { ctx, saved, workTrees, tokens };
}

describe('cursor-agent executor', () => {
  const noSsh = () => { throw new Error('no ssh in this test'); };
  const ex = createPrintAgentExecutor({ agent: 'cursor-agent', name: 'cursor', bin: FAKE_CURSOR, args: ['--force', '--trust'], sshAuth: noSsh });

  it('runs Cursor in print mode in the job\'s work tree, with the hopper protocol after the prompt, and finishes on HOPPER_DONE', async () => {
    reply('I wrote greeting.txt.\n\nHOPPER_DONE');
    const out = await ex.run(ctxFor({ prompt: 'Write a greeting', cwd: work, env: { HOPPER_REPO: 'o/r' }, model: 'sonnet-4' }, HERE).ctx);
    expect(out).toEqual({ kind: 'finished', result: { machine: 'local', summary: 'I wrote greeting.txt.', chatId: 'chat-1' } });
    const [call] = calls();
    expect(call!.cwd).toBe(work);
    expect(call!.env).toEqual({ TMPDIR: `/tmp/hopper-${ID}`, HOPPER_JOB_ID: ID, HOPPER_REPO: 'o/r', CURSOR_EMIT_MODEL_CALL_USAGE: '1' });
    expect(call!.argv.slice(0, -1)).toEqual(['-p', '--output-format', 'stream-json', '--workspace', work, '--force', '--trust', '--model', 'sonnet-4', '--']);
    expect(call!.argv.at(-1)).toMatch(/^Write a greeting\n\n\[hopper publishing rule\][\s\S]*HOPPER_FAILED followed by the reason\.$/);
    expect(readFileSync(join(work, '.worktrees', '.gitignore'), 'utf8')).toBe('*\n');
  });

  // Issue #3019 part 6: cursor-agent's JSON result carries the turn's `usage`, kept as the turn's token use and one usage event.
  it('keeps the turn\'s token use from its result\'s usage, as the cursor-agent harness', async () => {
    reply('Done.\n\nHOPPER_DONE');
    process.env.FAKE_CURSOR_USAGE = JSON.stringify({ inputTokens: 40, outputTokens: 12, cacheReadTokens: 900, cacheWriteTokens: 30 });
    const { ctx, tokens } = ctxFor({ prompt: 'Write a greeting', cwd: work, model: 'sonnet-4' }, HERE);
    await ex.run(ctx);
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({ session: 'chat-1', harness: 'cursor-agent', use: { models: [{ model: 'sonnet-4', turns: 1, input: 40, output: 12, cacheRead: 900, cacheWrite: 30 }] } });
    expect(tokens[0]!.use.calls).toEqual([expect.objectContaining({ id: 'r-1', model: 'sonnet-4', status: 'ok' })]);
  });

  // Issue #3019 part 8: in stream-json, with CURSOR_EMIT_MODEL_CALL_USAGE=1, cursor-agent prints each model call's usage.
  it('keeps one usage call per model call the stream prints, with its tool calls, and sums them into the turn\'s use', async () => {
    reply('Done.\n\nHOPPER_DONE');
    process.env.FAKE_CURSOR_USAGE = JSON.stringify({ inputTokens: 70, outputTokens: 20, cacheReadTokens: 1900, cacheWriteTokens: 30 });
    process.env.FAKE_CURSOR_CALLS = JSON.stringify([
      { id: 'mc-1', tools: 2, at: Date.parse('2026-12-02T10:00:03.000Z'), usage: { inputTokens: 40, outputTokens: 8, cacheReadTokens: 900, cacheWriteTokens: 30 } },
      { id: 'mc-2', at: Date.parse('2026-12-02T10:00:07.000Z'), usage: { inputTokens: 30, outputTokens: 12, cacheReadTokens: 1000, cacheWriteTokens: 0 } },
    ]);
    const { ctx, tokens } = ctxFor({ prompt: 'Write a greeting', cwd: work, model: 'sonnet-4' }, HERE);
    expect(await ex.run(ctx)).toMatchObject({ kind: 'finished' });
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({ session: 'chat-1', harness: 'cursor-agent', use: { models: [{ model: 'sonnet-4', turns: 2, input: 70, output: 20, cacheRead: 1900, cacheWrite: 30 }] } });
    expect(tokens[0]!.use.calls).toEqual([
      expect.objectContaining({ id: 'mc-1', turn: 'r-1', at: '2026-12-02T10:00:03.000Z', toolCalls: 2, input: 40 }),
      expect.objectContaining({ id: 'mc-2', turn: 'r-1', at: '2026-12-02T10:00:07.000Z', input: 30 }),
    ]);
  });

  it('runs with the job\'s way to the hopper, as herdr-claude does (issues #214, #652)', async () => {
    reply('Done.\n\nHOPPER_DONE');
    const { ctx } = ctxFor({ prompt: 'go', cwd: work }, HERE);
    await ex.run({ ...ctx, credentials: async () => ({ HOPPER_URL: 'http://hopper.test' }) });
    expect(calls().at(-1)!.env.HOPPER_URL).toBe('http://hopper.test');
  });

  it('carries the job rules it starts with in place of the default (issue #172)', async () => {
    reply('Done.\n\nHOPPER_DONE');
    const { ctx } = ctxFor({ prompt: 'go', cwd: work }, HERE);
    await ex.run({ ...ctx, jobRules: 'Always write in French.' });
    expect(calls().at(-1)!.argv.at(-1)).toMatch(/^go\n\nAlways write in French\.\n\[hopper work tree\][\s\S]*HOPPER_FAILED followed by the reason\.$/);
  });

  it('reports the job\'s work tree, so the lane running it shows where it works (issue #166)', async () => {
    reply('Done.\n\nHOPPER_DONE');
    const { ctx, workTrees } = ctxFor({ prompt: 'go', cwd: work }, HERE);
    await ex.run(ctx);
    expect(workTrees).toEqual([work]);
  });

  it('a question pauses the job with its chat; the answer resumes that chat', async () => {
    reply('Which language should it be in?\nHOPPER_QUESTION');
    const first = ctxFor({ prompt: 'Write a greeting', cwd: work }, HERE);
    expect(await ex.run(first.ctx)).toEqual({
      kind: 'question', question: { text: 'Which language should it be in?', recentOutput: 'Which language should it be in?\nHOPPER_QUESTION', detectedBy: 'marker' },
    });
    expect(first.saved.at(-1)).toEqual({ chatId: 'chat-1', cwd: work });
    process.env.FAKE_CURSOR_REPLY = 'Done in French.\n**HOPPER_DONE**';
    const next = ctxFor({ prompt: 'Write a greeting', cwd: work }, HERE, { state: first.saved.at(-1)! });
    expect(await ex.resume!(next.ctx, 'French.')).toEqual({ kind: 'finished', result: { machine: 'local', summary: 'Done in French.', chatId: 'chat-1' } });
    const resumed = calls().at(-1)!;
    expect(resumed.argv.slice(-4)).toEqual(['--resume', 'chat-1', '--', 'French.']);
  });

  it('HOPPER_FAILED fails the job with its reason', async () => {
    reply('Tried.\nHOPPER_FAILED the repo is archived');
    expect(await ex.run(ctxFor({ prompt: 'p', cwd: work }, HERE).ctx)).toEqual({ kind: 'failed', error: 'the repo is archived' });
  });

  // Issue #163: an answer without a marker is a status note, never a question.
  it('an answer without a marker opens no question: the hopper nudges in the same chat, and the job goes on', async () => {
    process.env.FAKE_CURSOR_REPLIES = JSON.stringify(['I looked at it and will now write the file.', 'Wrote it.\nHOPPER_DONE']);
    const progress: (string | undefined)[] = [];
    const { ctx } = ctxFor({ prompt: 'p', cwd: work }, HERE);
    expect(await ex.run({ ...ctx, progress: (m) => { progress.push(m); } })).toEqual({ kind: 'finished', result: { machine: 'local', summary: 'Wrote it.', chatId: 'chat-1' } });
    expect(calls().at(-1)!.argv.slice(-4)).toEqual(['--resume', 'chat-1', '--', STATUS_NOTE_NUDGE]);
    expect(progress).toContain('I looked at it and will now write the file.');
  });

  it('a question asked without the marker is nudged, and asked again with it', async () => {
    process.env.FAKE_CURSOR_REPLIES = JSON.stringify(['Anything else?', 'Should the README change too?\nHOPPER_QUESTION']);
    expect(await ex.run(ctxFor({ prompt: 'p', cwd: work }, HERE).ctx)).toMatchObject({ kind: 'question', question: { text: 'Should the README change too?', detectedBy: 'marker' } });
  });

  it('fails the job when the agent keeps answering without a marker after three nudges', async () => {
    reply('Still thinking.');
    expect(await ex.run(ctxFor({ prompt: 'p', cwd: work }, HERE).ctx)).toEqual({ kind: 'failed', error: 'cursor-agent answered 4 times in a row without a marker: Still thinking.' });
    expect(calls()).toHaveLength(4);
  });

  it('Cursor failing — not signed in, or an error result — fails the job with what it said', async () => {
    process.env.FAKE_CURSOR_MODE = 'exit1';
    expect(await ex.run(ctxFor({ prompt: 'p', cwd: work }, HERE).ctx)).toEqual({
      kind: 'failed', error: "cursor-agent exited 1 on local: Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.",
    });
    process.env.FAKE_CURSOR_MODE = 'error';
    reply('model not available');
    expect(await ex.run(ctxFor({ prompt: 'p', cwd: work }, HERE).ctx)).toEqual({ kind: 'failed', error: 'cursor-agent on local: model not available' });
  });

  it('runs over ssh on an ssh target, in the same work tree path there', async () => {
    const overSsh = createPrintAgentExecutor({ agent: 'cursor-agent', name: 'cursor', bin: FAKE_CURSOR, args: [], sshBin: FAKE_SSH, sshAuth: testSshAuth(join(dir, 'auth')) });
    reply("It's done.\nHOPPER_DONE");
    expect(await overSsh.run(ctxFor({ prompt: "it's a test" }, { ...LAPTOP, workTree: work }).ctx)).toEqual({ kind: 'finished', result: { machine: 'laptop', summary: "It's done.", chatId: 'chat-1' } });
    expect(calls().at(-1)).toMatchObject({ cwd: work, argv: ['-p', '--output-format', 'stream-json', '--workspace', work, '--', expect.stringMatching(/^it's a test\n/)] });
    const ssh = JSON.parse(readFileSync(join(dir, 'ssh-calls.jsonl'), 'utf8').trim().split('\n').at(-1)!) as { argv: string[] };
    expect(ssh.argv.slice(ssh.argv.indexOf('--') + 1, -1)).toEqual(['laptop.example']);
  });

  it('resolves ~ in the work tree against the ssh target\'s home, never this process\'s (issue #323)', async () => {
    const overSsh = createPrintAgentExecutor({ agent: 'cursor-agent', name: 'cursor', bin: FAKE_CURSOR, args: [], sshBin: FAKE_SSH, sshAuth: testSshAuth(join(dir, 'auth')) });
    reply('Done.\nHOPPER_DONE');
    const { ctx, workTrees } = ctxFor({ prompt: 'p' }, { ...LAPTOP, home: dir, workTree: '~/work' });
    expect(await overSsh.run(ctx)).toMatchObject({ kind: 'finished' });
    expect(workTrees).toEqual([work]);
    expect(calls().at(-1)).toMatchObject({ cwd: work });
    expect(await overSsh.run(ctxFor({ prompt: 'p' }, { ...LAPTOP, workTree: '~/work' }).ctx)).toEqual({
      kind: 'failed', error: 'cannot resolve the work tree ~/work on laptop: its home is not known yet (the machine has not answered a probe)',
    });
  });

  it('refuses the machine\'s home as the work tree: Cursor never starts (issue #314)', async () => {
    expect(await ex.run(ctxFor({ prompt: 'p', cwd: '~' }, { ...HERE, id: 'laptop', ssh: 'laptop', home: dir }).ctx)).toEqual({
      kind: 'failed', error: 'the work tree ~ on laptop is its home or above it: a job runs only in a directory below the home; give the machine a work tree such as ~/hopper-jobs',
    });
  });

  // A client target runs it through its client (issue #865, test/adapters/print-agent-client.test.ts).
  it('refuses a container target: Cursor runs here, over ssh or on a client target', async () => {
    expect(await ex.run(ctxFor({ prompt: 'p' }, { ...HERE, id: 'box', containerImage: 'c' }).ctx)).toEqual({ kind: 'failed', error: 'cursor-agent does not run on container target box: it has no agent' });
  });

  it('cancel stops Cursor', async () => {
    process.env.FAKE_CURSOR_MODE = 'hang';
    const ac = new AbortController();
    const run = ex.run(ctxFor({ prompt: 'p', cwd: work }, HERE, { signal: ac.signal }).ctx);
    setTimeout(() => ac.abort('cancel'), 200);
    expect(await run).toEqual({ kind: 'failed', error: 'aborted' });
  });

  it('validates a prompt payload, and is not idempotent: a restart never runs an agent twice', () => {
    expect(ex.validate({ prompt: 'do it' })).toBeNull();
    expect(ex.validate({ body: 'do it' })).toMatch(/prompt/);
    expect(ex.idempotent).toBe(false);
  });
});
