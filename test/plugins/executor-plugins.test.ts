// Phase 5 slice 3: the built-in executor plugins (herdr-claude, test) — options, detection (cheap:
// `which` only, never a model call, never a GUI), create — and the command-bearing mark on every
// option that names a program, its arguments, a working directory or an interpreter.
import { hopperSshAuth } from '../../src/executors/ssh.ts';
import { basename, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import anthropicApi from '../../src/plugins/escalation-level/anthropic-api/index.ts';
import claudeCli from '../../src/plugins/escalation-level/claude-cli/index.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import codex from '../../src/plugins/executor/codex/index.ts';
import cursorAgent from '../../src/plugins/executor/cursor-agent/index.ts';
import herdrClaude, { herdrClaudePlugin } from '../../src/plugins/executor/herdr-claude/index.ts';
import claude from '../../src/plugins/executor/claude/index.ts';
import omp from '../../src/plugins/executor/omp/index.ts';
import opencode from '../../src/plugins/executor/opencode/index.ts';
import testExecutor from '../../src/plugins/executor/test/index.ts';
import { optionsJsonSchema, parseOptions } from '../../src/plugins/options.ts';
import gateRouter from '../../src/plugins/router/gate-router/index.ts';
import type { PluginDefinition, Role } from '../../src/plugins/sdk.ts';
import { createFakeHerdrClient } from '../../src/executors/herdr/index.ts';
import { fakeKit, fixedClock, useTempDirs } from './support.ts';

const temp = useTempDirs();
const logger = { info() {}, warn() {} };
const ctx = (dir: string) => ({ clock: fixedClock, logger, dataDir: dir, userEnv: {}, sshAuth: () => hopperSshAuth({ env: () => undefined, dataDir: dir }), agentCall: async () => ({ error: 'no model call in this test' }), recordCall: async <T,>(_a: unknown, run: (s: AbortSignal) => Promise<{ value: T }>) => (await run(new AbortController().signal)).value, secretName: (n: string) => n, scratchDir: join(dir, 'scratch'), instanceName: 'x', env: () => undefined, client: () => undefined });

/** The options `def` would get from `raw`, as its own options type. */
function options<O>(def: PluginDefinition<Role, O>, raw: unknown = {}): O {
  const r = parseOptions(def, raw);
  if (!r.ok) throw new Error(r.error);
  return r.options as O;
}

/** The options' JSON Schema properties, as /api/plugins shows them. */
const props = (def: PluginDefinition) => (optionsJsonSchema(def) as { properties: Record<string, Record<string, unknown>> }).properties;

describe('built-in executor plugins are listed', () => {
  it('herdr-claude, herdr-omp, cursor-agent, codex, opencode, omp, claude, command, kubernetes and test, role executor', () => {
    const executors = BUILTIN_PLUGINS.filter((p) => p.role === 'executor').map((p) => p.id).sort();
    expect(executors).toEqual(['claude', 'codex', 'command', 'cursor-agent', 'herdr-claude', 'herdr-omp', 'kubernetes', 'omp', 'opencode', 'test']);
  });
});

describe('cursor-agent (issue #142)', () => {
  it('options: Cursor\'s CLI agent, allowed to run its tools and trusting the work tree; every option command-bearing', () => {
    // No work tree of its own: a job's is its machine's (issue #361).
    expect(options(cursorAgent)).toEqual({ bin: 'cursor-agent', args: ['--force', '--trust'], sshBin: 'ssh' });
    const p = props(cursorAgent);
    for (const key of ['bin', 'args', 'sshBin']) expect(p[key]!.commandBearing, key).toBe(true);
  });

  it('detect: available either way, `which` only — a machine over ssh may have Cursor where this one has none', async () => {
    const version = vi.fn(async () => '1');
    expect(await cursorAgent.detect(fakeKit({ which: async (b: string) => `/usr/bin/${b}`, version }), options(cursorAgent)))
      .toEqual({ status: 'available', detail: '/usr/bin/cursor-agent' });
    expect(await cursorAgent.detect(fakeKit({ which: async () => undefined, version }), options(cursorAgent)))
      .toEqual({ status: 'available', detail: 'cursor-agent is not on this machine: its jobs run only on machines that have it' });
    expect(version).not.toHaveBeenCalled();
  });

  it('create: the executor under the instance name, never idempotent', async () => {
    const dir = temp();
    const ex = await cursorAgent.create({ ...ctx(dir), instanceName: 'cursor' }, options(cursorAgent));
    expect(ex.name).toBe('cursor');
    expect(ex.idempotent).toBe(false);
    expect(typeof ex.resume).toBe('function');
  });
});

// Issue #307: an executor per agent box's CLI, each one print-mode run per turn, as cursor-agent.
describe.each([
  { def: codex, bin: 'codex', args: ['--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check'] },
  { def: opencode, bin: 'opencode', args: ['--auto'] },
  { def: omp, bin: 'omp', args: ['--auto-approve'] },
  // Issue #533: Claude Code in print mode, which shows no screen to answer.
  { def: claude, bin: 'claude', args: ['--dangerously-skip-permissions'] },
])('$bin (issues #307, #533)', ({ def, bin, args }) => {
  it('options: the CLI on PATH, running its tools without asking; no work tree of its own (issue #361); every option command-bearing', () => {
    expect(options(def)).toEqual({ bin, args, sshBin: 'ssh' });
    const p = props(def);
    for (const key of ['bin', 'args', 'sshBin']) expect(p[key]!.commandBearing, key).toBe(true);
  });

  it('detect: available either way, `which` only — its jobs run on the machines that have it', async () => {
    expect(await def.detect(fakeKit({ which: async () => undefined }), options(def)))
      .toEqual({ status: 'available', detail: `${bin} is not on this machine: its jobs run only on machines that have it` });
  });

  it('create: the executor under the instance name, never idempotent, resumable', async () => {
    const ex = await def.create({ ...ctx(temp()), instanceName: bin }, options(def));
    expect(ex).toMatchObject({ name: bin, idempotent: false });
    expect(typeof ex.resume).toBe('function');
  });
});

// Issue #3467: omp's events and flags change between its releases, so detection says which version is here.
describe('omp says its version (issue #3467)', () => {
  const found = (version: string | undefined) => omp.detect(fakeKit({ which: async () => '/usr/bin/omp', version: async () => version }), options(omp));

  it.each(['omp/16.0.0', 'omp/17.2.11', 'omp/19.8.9'])('%s: supported', async (version) => {
    expect(await found(version)).toEqual({ status: 'available', detail: `/usr/bin/omp (${version})` });
  });

  it('a version older than the oldest supported one: still available, and said so', async () => {
    expect(await found('omp/15.13.0')).toEqual({ status: 'available', detail: '/usr/bin/omp (omp/15.13.0): older than 16.0.0, the oldest version the hopper supports' });
  });

  it.each([undefined, 'no number'])('a version it cannot read (%s): still available, and said so', async (version) => {
    expect(await found(version)).toEqual({ status: 'available', detail: '/usr/bin/omp: its version cannot be read; the hopper supports 16.0.0 and later' });
  });

  it('asks the CLI its options name, once found', async () => {
    const version = vi.fn(async () => 'omp/19.8.9');
    await omp.detect(fakeKit({ which: async (b) => b, version }), options(omp, { bin: '/opt/omp' }));
    expect(version).toHaveBeenCalledWith('/opt/omp');
    version.mockClear();
    await omp.detect(fakeKit({ which: async () => undefined, version }), options(omp));
    expect(version).not.toHaveBeenCalled();
  });
});

describe('herdr-claude', () => {
  it('options default to what the env defaulted to before plugins', () => {
    expect(options(herdrClaude)).toEqual({
      bin: 'herdr', claudeBin: 'claude', session: 'hopper', yolo: true, args: [],
      trustWorkdir: true, unattended: true, jobWorktrees: true, sharedDependencies: true, pollMs: 1000, idleNudgeMs: 20000, promptSteadyMs: 2000,
    });
  });

  // Issue #533: on by default, so a job on a machine nobody watches never waits on a key press; set per instance in the UI.
  it('unattended: on by default, its own option, described for the UI', () => {
    expect(parseOptions(herdrClaude, { unattended: false })).toMatchObject({ ok: true, options: { unattended: false } });
    expect(props(herdrClaude).unattended!.description).toMatch(/^unattended: Claude starts with no key press/);
  });

  it('names no work tree of its own (issue #361) and refuses the default herdr session', () => {
    expect(options(herdrClaude)).not.toHaveProperty('cwd');
    expect(parseOptions(herdrClaude, { session: 'default' })).toEqual({ ok: false, error: expect.stringMatching(/session/) });
  });

  it('detect: herdr and the claude CLI on PATH → available; `which` only', async () => {
    const which = vi.fn(async (bin: string) => `/usr/bin/${bin}`);
    const version = vi.fn(async () => '1');
    const d = await herdrClaude.detect(fakeKit({ which, version }), options(herdrClaude, { bin: 'herdr', claudeBin: 'claude' }));
    expect(d).toEqual({ status: 'available', detail: expect.stringContaining('/usr/bin/herdr') });
    expect(which.mock.calls.map((c) => c[0]).sort()).toEqual(['claude', 'herdr']);
    expect(version).not.toHaveBeenCalled();
  });

  it.each([
    ['herdr missing', 'herdr', /herdr not found: herdr/],
    ['claude missing', 'claude', /claude not found: claude/],
  ])('detect: %s → unavailable', async (_n, missing, why) => {
    const kit = fakeKit({ which: async (bin) => (bin === missing ? undefined : `/usr/bin/${bin}`) });
    expect(await herdrClaude.detect(kit, options(herdrClaude))).toEqual({ status: 'unavailable', reason: expect.stringMatching(why) });
  });

  it('create: a herdr-claude executor over the herdr CLI (nothing runs until a job does)', async () => {
    const ex = await herdrClaude.create(ctx(temp()), options(herdrClaude, { bin: '/nonexistent/herdr' }));
    expect(ex).toMatchObject({ name: 'herdr-claude', idempotent: false });
    expect(ex.validate({ prompt: 'p', cwd: '/tmp' })).toBeNull();
  });

  it('with a HerdrClient seam (tests): available whatever is installed, and the seam is driven', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [] });
    const seamed = herdrClaudePlugin(herdr);
    expect(seamed.id).toBe('herdr-claude');
    expect(await seamed.detect(fakeKit({ which: async () => undefined }), options(seamed))).toMatchObject({ status: 'available' });
    const ex = await seamed.create(ctx(temp()), options(seamed));
    expect(ex.name).toBe('herdr-claude');
  });

  // Issue #267: yolo is the instance's choice, on by default; Claude starts with it on the command.
  it.each([
    [{}, ['--dangerously-skip-permissions', '--settings', '{"skipDangerousModePermissionPrompt":true}']],
    [{ yolo: false, args: ['--dangerously-skip-permissions', '--model', 'opus'] }, ['--model', 'opus']],
  ])('starts Claude with yolo on the command, or without it (%j)', async (raw, args) => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [{ output: ['● ok', 'HOPPER_DONE'] }] });
    const seamed = herdrClaudePlugin(herdr);
    const ex = await seamed.create(ctx(temp()), options(seamed, { ...raw, pollMs: 1 }));
    const ac = new AbortController();
    await ex.run({
      job: { id: 'abcdef12-0000', spec: { executor: 'herdr-claude', payload: { prompt: 'go' } }, priority: 50, status: 'running', approved: false, createdAt: '', updatedAt: '', attempts: 1 },
      laneId: 'local/lane-1', machine: { id: 'local', label: 'l', maxLanes: 1, online: true, executors: ['herdr-claude'], workTree: temp() }, signal: ac.signal,
      progress() {}, saveState() {}, workTree() {},
    });
    // Then the session the hopper chose (issue #501).
    expect(herdr.agentStarts.map((s) => s.args)).toEqual([[...args, '--session-id', expect.stringMatching(/^[0-9a-f-]{36}$/)]]);
  });

  // Issue #379: each job its own git worktree of a git repository work tree, on by default; off, jobs share the work tree.
  it.each([
    [{}, true],
    [{ jobWorktrees: false }, false],
  ])('makes each job its own worktree of a git repository work tree, on by default (%j)', async (raw, made) => {
    const cwd = temp();
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [{ output: ['● ok', 'HOPPER_DONE'] }], repositories: [cwd] });
    const seamed = herdrClaudePlugin(herdr);
    const ex = await seamed.create(ctx(temp()), options(seamed, { ...raw, pollMs: 1 }));
    const trees: string[] = [];
    await ex.run({
      job: { id: 'abcdef12-0000', spec: { executor: 'herdr-claude', payload: { prompt: 'go' } }, priority: 50, status: 'running', approved: false, createdAt: '', updatedAt: '', attempts: 1 },
      laneId: 'local/lane-1', machine: { id: 'local', label: 'l', maxLanes: 1, online: true, executors: ['herdr-claude'], workTree: cwd }, signal: new AbortController().signal,
      progress() {}, saveState() {}, workTree(path) { trees.push(path); },
    });
    expect(trees.at(-1)).toBe(made ? `${cwd}/.worktrees/${basename(cwd)}/abcdef12-0000` : cwd);
  });
});

describe('test', () => {
  it('no options, always available, creates the test executor', async () => {
    expect(options(testExecutor)).toEqual({});
    expect(await testExecutor.detect(fakeKit({ which: async () => undefined }), {})).toEqual({ status: 'available' });
    const ex = await testExecutor.create(ctx(temp()), {});
    expect(ex).toMatchObject({ name: 'test', idempotent: true });
    expect(ex.validate({ op: 'echo' })).toBeNull();
  });
});

describe('command-bearing options carry the mark into JSON Schema (design.md "UI and mutation")', () => {
  it.each([
    ['herdr-claude', herdrClaude, ['bin', 'claudeBin', 'yolo', 'args']],
    ['claude-cli', claudeCli, ['bin', 'sshBin']],
    ['anthropic-api', anthropicApi, ['apiKeyEnv', 'baseUrl']],
    ['gate-router', gateRouter, ['jevPath', 'python']],
  ] as [string, PluginDefinition, string[]][])('%s', (_id, def, marked) => {
    const p = props(def);
    const bearing = Object.keys(p).filter((k) => p[k]!.commandBearing === true).sort();
    expect(bearing).toEqual([...marked].sort());
  });
});
