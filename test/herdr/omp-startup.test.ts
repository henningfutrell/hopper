import { describe, expect, it, vi } from 'vitest';
import type { ExecutionContext, ExecutionOutcome } from '../../src/domain/ports.ts';
import type { HerdrClient } from '../../src/executors/herdr/client.ts';
import type { Interrupt } from '../../src/executors/herdr/monitor.ts';
import type { ClaudeJobPayload } from '../../src/executors/herdr/payload.ts';
import { createFakeHerdrClient, type FakeHerdrClient, type FakeHerdrOptions } from '../../src/executors/herdr/fake-client.ts';
import { answerDialog, readyFor } from '../../src/executors/herdr/before-send.ts';
import { openPane, startClaude, startInPane, type PaneState, type StartDeps } from '../../src/executors/herdr/start.ts';
import { MAX_STARTUP_SCREENS } from '../../src/executors/herdr/startup.ts';
import { startupStep } from '../../src/executors/herdr/startup-screens.ts';
import { ownCommandProbes, readPaneAnswer } from '../../src/executors/herdr/pane-answer.ts';
import { createHerdrClaudeExecutor } from '../../src/executors/herdr/executor.ts';
import { LOST_NOTE, RESTORED_NOTE } from '../../src/executors/herdr/restored.ts';
import { MCP_ATTACH_SERVERS_VARIABLE, MCP_ATTACH_VARIABLE, MCP_CONFIG_VARIABLE } from '../../src/domain/mcp-registry.ts';
import { CWD, JOB_ID, contextFor, fakeClock, jobWith } from './support.ts';

const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const SETUP = ['Sign in to your providers', 'Choose your default model', 'Choose glyph mode', 'Choose composer shape', 'Pick a theme', 'Keep omp up to date']
  .map((title, i) => ['omp', `Setup step ${i + 1} of 6`, title]);

interface StartupFixture {
  herdr: FakeHerdrClient;
  d: StartDeps;
  p: ClaudeJobPayload;
  ctx: ExecutionContext;
  saved: Record<string, unknown>[];
  progress: { message?: string }[];
  sessions: string[];
}

function fixture(options: FakeHerdrOptions = {}, overrides: Partial<StartDeps> = {}): StartupFixture {
  const herdr = createFakeHerdrClient(options);
  const { clock, sleep } = fakeClock();
  const d: StartDeps = { herdr, clock, sleep, agentKind: 'omp', pollMs: 1000, promptSteadyMs: 0, claudeArgs: ['--auto-approve'], trustWorkdir: true, yolo: true, unattended: true, jobWorktrees: false, sharedDependencies: false, newSession: () => SESSION, ...overrides };
  const context = contextFor(jobWith({ prompt: 'do the work', cwd: CWD }));
  const p = { prompt: 'do the work', cwd: CWD, env: {}, timeoutMs: 60000 };
  return { herdr, d, p, ...context };
}

async function start(f: StartupFixture, env: Record<string, string> = {}, resume?: string): Promise<PaneState | ExecutionOutcome | Interrupt> {
  return startInPane(f.d, f.ctx, f.p, { env: async () => env, opened: () => null, close: async (s) => f.herdr.closePane(s.paneId), random: () => 0, ...(resume ? { resume } : {}) });
}

function pane(s: PaneState | ExecutionOutcome | Interrupt): PaneState {
  if ('kind' in s || 'interrupt' in s) throw new Error(JSON.stringify(s));
  return s;
}

describe('omp pane startup', () => {
  it('starts interactive omp with its model and a recorded UUID, without Claude configuration or flags', async () => {
    const f = fixture({ scopes: true, runtime: 'own', sandbox: 'on', repositories: [CWD], deps: 'linked' }, { jobWorktrees: true, sharedDependencies: true });
    f.p.model = 'openai/gpt-5.2';
    const env = { KEEP_THIS: 'yes' };
    const s = pane(await start(f, env));
    expect(f.herdr.agentStarts).toEqual([expect.objectContaining({ kind: 'omp', args: ['--auto-approve', '--model', 'openai/gpt-5.2', '--session-id', SESSION] })]);
    expect(s.agentSession).toBe(SESSION);
    expect(f.sessions).toEqual([SESSION]);
    expect(s.scope).toBe(`hopper-job-${JOB_ID}`);
    expect(s.containerRuntime).toBeDefined();
    expect(s.jobWorktree).toBeDefined();
    expect(s.sharedDependencies).toBe(true);
    expect(f.herdr.seeds).toEqual([]);
    const tab = f.herdr.calls.find((c) => c.method === 'createTab')!.args[0] as Parameters<HerdrClient['createTab']>[0];
    expect(tab.env).toMatchObject({ KEEP_THIS: 'yes', HOPPER_JOB_ID: JOB_ID, TMPDIR: `/tmp/hopper-${JOB_ID}` });
    expect(Object.keys(tab.env ?? {}).filter((k) => k.startsWith('CLAUDE_') || k === 'DISABLE_AUTOUPDATER')).toEqual([]);
  });

  it('uses omp resume instead of opening a different session', async () => {
    const f = fixture();
    const newSession = vi.fn(() => 'must-not-be-used');
    f.d.newSession = newSession;
    const s = pane(await start(f, {}, SESSION));
    expect(s.agentSession).toBe(SESSION);
    expect(newSession).not.toHaveBeenCalled();
    expect(f.herdr.agentStarts[0]!.args).toEqual(['--auto-approve', '--resume', SESSION]);
  });

  it('does not pass Claude usage-receiver arguments to omp', async () => {
    const f = fixture();
    const s = await openPane(f.d, f.ctx, CWD, {});
    expect(await startClaude(f.d, f.ctx, s, f.p, undefined, undefined, { url: 'http://127.0.0.1:1234/job/otel', prompts: true })).toBeNull();
    expect(f.herdr.agentStarts[0]!.args).toEqual(['--auto-approve', '--session-id', SESSION]);
  });

  it('takes attached omp MCP plugins, reports their harness, and refuses strict registry mode without starting', async () => {
    const f = fixture();
    const mcpServers = vi.fn();
    f.ctx.mcpServers = mcpServers;
    pane(await start(f, { [MCP_ATTACH_VARIABLE]: '/job/credentials/mcp/config.json', [MCP_ATTACH_SERVERS_VARIABLE]: JSON.stringify([{ name: 'docs', type: 'stdio', command: 'docs-server', args: [] }]) }));
    expect(f.herdr.agentStarts[0]!.args).toContain('--plugin-dir=/job/credentials/mcp');
    expect(mcpServers).toHaveBeenCalledWith('omp', ['docs'], [], undefined);
    const strict = fixture();
    expect(await start(strict, { [MCP_CONFIG_VARIABLE]: '/job/registry.json' })).toMatchObject({ kind: 'failed', error: expect.stringContaining('cannot hold omp') });
    expect(strict.herdr.agentStarts).toEqual([]);
  });

  it('dismisses all known optional first-run steps with only Escape, even when herdr reports idle', async () => {
    const f = fixture({ ompSetupScreens: SETUP, idleAtStartupScreens: true });
    pane(await start(f));
    expect(f.herdr.keys.filter((k) => k.keys.includes('esc')).map((k) => k.keys)).toEqual(SETUP.map(() => ['esc']));
    expect(f.herdr.keys.some((k) => k.keys.includes('enter'))).toBe(false);
    expect(f.herdr.seeds).toEqual([]);
  });

  it('leaves setup for a question when unattended is off, keeps the prompt unsent, and accepts an explicit skip answer', async () => {
    const f = fixture({ ompSetupScreens: [SETUP[0]!], idleAtStartupScreens: true }, { unattended: false });
    const s = pane(await start(f));
    const held = await readyFor(f.d, f.ctx, s, 'the job prompt', 'the job prompt');
    expect(held).toMatchObject({ kind: 'question', question: { text: expect.stringContaining('Sign in to your providers'), detectedBy: 'blocked' } });
    expect(f.saved.at(-1)).toMatchObject({ turn: { text: 'the job prompt', unsent: true } });
    expect(f.herdr.keys).toEqual([]);
    expect(f.herdr.prompts).toEqual([]);
    expect(await answerDialog(f.d, f.ctx, s, 'Skip', false)).toBeNull();
    expect(f.herdr.keys.at(-1)?.keys).toEqual(['esc']);
    expect(await readyFor(f.d, f.ctx, s, 'the job prompt', 'the job prompt')).toHaveProperty('paneId', s.paneId);
  });

  it('never escapes an unknown setup screen, even if it advertises Escape', async () => {
    const unknown = ['omp', 'Setup step 7 of 7', 'Delete all provider accounts', 'Esc skip'];
    const f = fixture({ ompSetupScreens: [unknown], idleAtStartupScreens: true });
    const s = pane(await start(f));
    expect(await readyFor(f.d, f.ctx, s, 'go', 'go')).toMatchObject({ kind: 'question', question: { text: expect.stringContaining('Delete all provider accounts') } });
    expect(f.herdr.keys).toEqual([]);
  });

  it('does not submit an unmatched answer to an unknown native omp dialog', async () => {
    const f = fixture();
    const s = pane(await start(f));
    vi.spyOn(f.herdr, 'read').mockResolvedValue('Allow deleting all files?\n[y] allow [n] deny');
    expect(await answerDialog(f.d, f.ctx, s, 'yes', true)).toMatchObject({ kind: 'question', question: { text: expect.stringContaining('does not match a known control') } });
    expect(f.herdr.texts).toEqual([]);
    expect(f.herdr.keys).toEqual([]);
  });

  it('caps safe setup dismissal instead of blindly escaping an endless setup sequence', async () => {
    const screens = Array.from({ length: MAX_STARTUP_SCREENS + 2 }, (_, i) => SETUP[i % SETUP.length]!);
    const f = fixture({ ompSetupScreens: screens });
    pane(await start(f));
    expect(f.herdr.keys.filter((k) => k.keys.includes('esc'))).toHaveLength(MAX_STARTUP_SCREENS);
  });

  it('retries only native pane-busy and startup timeout in a fresh pane', async () => {
    const f = fixture({ shellNotReadyStarts: 2, startupTimeouts: 1 });
    pane(await start(f));
    expect(f.herdr.closed).toEqual(['w1:p1']);
    expect(f.herdr.agentStarts.map((a) => a.paneId)).toEqual(['w1:p1', 'w1:p2']);
    expect(f.progress.some((p) => p.message?.startsWith('omp did not start'))).toBe(true);
  });

  it.each(['lost', 'restored'] as const)('resumes the same omp session in a freshly isolated pane after its old pane is %s', async (mode) => {
    const f = fixture({ turns: [{ output: ['Which colour?', 'HOPPER_QUESTION'] }, { output: ['Painted blue.', 'HOPPER_DONE'] }] });
    const executor = createHerdrClaudeExecutor({ ...f.d, idleNudgeMs: 20000 });
    expect(await executor.run(f.ctx)).toMatchObject({ kind: 'question' });
    const state = f.saved.at(-1) as unknown as PaneState;
    const session = f.sessions[0]!;
    if (mode === 'lost') f.herdr.killAgent(state.agentName);
    else f.herdr.restartServer();
    const again = contextFor(jobWith({ prompt: 'do the work', cwd: CWD }, { executorState: { ...state }, agentSession: session }));
    again.ctx.credentials = async () => ({ HOPPER_URL: 'http://127.0.0.1:1234', JOB_CREDENTIAL: 'placed-again' });
    expect(await executor.resume!(again.ctx, 'Blue.')).toMatchObject({ kind: 'finished' });
    expect(f.herdr.closed).toContain(state.paneId);
    expect(f.herdr.agentStarts.at(-1)).toMatchObject({ kind: 'omp', args: ['--auto-approve', '--resume', session] });
    expect(f.herdr.agentStarts.at(-1)!.paneId).not.toBe(state.paneId);
    expect(f.herdr.prompts.at(-1)?.text).toBe(`${mode === 'lost' ? LOST_NOTE : RESTORED_NOTE}\n\nBlue.`);
    const tabs = f.herdr.calls.filter((call) => call.method === 'createTab').map((call) => call.args[0] as Parameters<HerdrClient['createTab']>[0]);
    expect(tabs.at(-1)?.env).toMatchObject({ JOB_CREDENTIAL: 'placed-again', HOPPER_JOB_ID: JOB_ID });
    expect(f.herdr.seeds).toEqual([]);
  });

  it('nudges omp through its pane rather than herdr agent prompt', async () => {
    const f = fixture({ turns: [{ output: ['The work is finished.', 'HOPPER_DONE'] }] });
    const s = pane(await start(f));
    const probes = ownCommandProbes(() => f.herdr, 'omp');
    expect(await probes.nudgeInPane({ ...f.ctx.job, executorState: { ...s } }, 'go on')).toBe(true);
    expect(f.herdr.prompts).toEqual([{ name: s.agentName, text: 'go on' }]);
    expect(f.herdr.calls.some((call) => call.method === 'prompt')).toBe(false);
    expect(f.herdr.keys.at(-1)?.keys).toEqual(['enter']);
  });

  it('detects an owner going past an omp question without guessing the tinted user echo', async () => {
    const f = fixture();
    const s = pane(await start(f));
    vi.spyOn(f.herdr, 'getAgent').mockResolvedValue({ paneId: s.paneId, status: 'idle', stateChangeSeq: 5 });
    vi.spyOn(f.herdr, 'read').mockResolvedValue(['task anchor', 'Which colour?', 'HOPPER_QUESTION', ' π > model > /work', '', '╰─ ⇧⇥ to change thinking effort'].join('\n'));
    const answered = await readPaneAnswer(f.herdr, { ...s, parkedSeq: 3, turn: { seq: 2, anchor: 'task anchor', blockedAtSend: false } }, f.d.clock, 'omp');
    expect(answered).toMatchObject({ executorState: { turn: { anchor: 'task anchor', markersAfter: expect.any(Number) } } });
    expect(answered).not.toHaveProperty('answer');
  });

  it('reattaches an unsent omp prompt after setup is dismissed even without a native sequence move', async () => {
    const f = fixture();
    const s = pane(await start(f));
    vi.spyOn(f.herdr, 'getAgent').mockResolvedValue({ paneId: s.paneId, status: 'idle', stateChangeSeq: 3 });
    const read = vi.spyOn(f.herdr, 'read').mockResolvedValue([' π > model > /work', '', '╰─ ⇧⇥ to change thinking effort'].join('\n'));
    const state: PaneState & { turn: NonNullable<PaneState['turn']> } = { ...s, parkedSeq: 3, turn: { seq: 3, anchor: 'task anchor', text: 'task anchor', blockedAtSend: true, unsent: true } };
    expect(await readPaneAnswer(f.herdr, state, f.d.clock, 'omp')).toMatchObject({ executorState: { turn: { unsent: true } } });
    read.mockResolvedValue(SETUP[0]!.join('\n'));
    expect(await readPaneAnswer(f.herdr, state, f.d.clock, 'omp')).toBeNull();
  });

  it('keeps the default Claude start, its environment, and config seeding unchanged', async () => {
    const f = fixture({}, { agentKind: undefined, claudeArgs: ['--dangerously-skip-permissions'] });
    pane(await start(f));
    expect(f.herdr.agentStarts[0]).not.toHaveProperty('kind');
    expect(f.herdr.agentStarts[0]!.args).toEqual(['--dangerously-skip-permissions', '--session-id', SESSION]);
    expect(f.herdr.seeds).not.toEqual([]);
    const tab = f.herdr.calls.find((c) => c.method === 'createTab')!.args[0] as Parameters<HerdrClient['createTab']>[0];
    expect(tab.env).toMatchObject({ CLAUDE_CODE_TMPDIR: `${CWD}/.worktrees/@scratch/${JOB_ID}`, CLAUDE_CODE_DISABLE_DANGEROUS_RM_TIMEOUT: '1', DISABLE_AUTOUPDATER: '1' });
    expect(startupStep('Choose the text style', { cwd: CWD, trustWorkdir: true, yolo: true, unattended: true })).toEqual({ keys: ['enter'], did: 'kept the default text style' });
  });
});
