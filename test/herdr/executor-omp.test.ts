import { describe, expect, it } from 'vitest';
import type { Job } from '../../src/domain/types.ts';
import { createFakeHerdrClient, createHerdrClaudeExecutor, type FakeHerdrOptions } from '../../src/executors/herdr/index.ts';
import { LOCAL, contextFor, fakeClock, jobWith, until } from './support.ts';

const PR = 'https://github.com/example/repo/pull/42';
const DONE = { output: ['Painted blue.', PR, 'HOPPER_DONE'] };
const ASK = { output: ['Which colour?', 'HOPPER_ASK'] };
const machine = { ...LOCAL, executors: ['herdr-omp'] };
const job = (extra: Partial<Job> = {}) => {
  const j = jobWith({ prompt: 'Paint the shed', timeoutMs: 20_000 }, extra);
  return { ...j, spec: { ...j.spec, executor: 'herdr-omp' } };
};
function setup(options: FakeHerdrOptions = {}) {
  const herdr = createFakeHerdrClient({ session: 'hopper-test', ...options });
  const { clock, sleep } = fakeClock();
  const executor = createHerdrClaudeExecutor({ herdr, clock, sleep, agentKind: 'omp', claudeArgs: ['--auto-approve'], trustWorkdir: false, unattended: true, pollMs: 10, promptSteadyMs: 20, idleNudgeMs: 100 });
  return { herdr, executor, clock };
}

const context = (j = job()) => contextFor(j, 'local/lane-1', machine);

describe('omp in a herdr pane', () => {
  it('uses pane delivery, never the unreliable agent prompt waiter, and keeps the finished PR link', async () => {
    const { executor, herdr } = setup({ turns: [DONE] });
    herdr.failNext('prompt', 'agent_prompt_stalled');
    const out = await executor.run(context().ctx);
    expect(executor.name).toBe('herdr-omp');
    expect(out).toEqual({ kind: 'finished', result: { summary: `Painted blue.\n${PR}`, paneId: 'w1:p1' } });
    expect(herdr.calls.some((c) => c.method === 'prompt')).toBe(false);
    expect(herdr.texts[0]!.text).toContain('Paint the shed');
    expect(herdr.texts[0]!.text.startsWith('\x1b[200~')).toBe(true);
    expect(herdr.texts[0]!.text.endsWith('\x1b[201~')).toBe(true);
    expect(herdr.agentStarts[0]).toMatchObject({ kind: 'omp', args: ['--auto-approve', '--session-id', expect.any(String)] });
    expect(herdr.agentStarts[0]!.args).not.toContain('--settings');
    expect(herdr.agentStarts[0]!.args).not.toContain('--dangerously-skip-permissions');
    expect(herdr.seeds).toEqual([]);
  });

  it('asks and resumes with the answer in the same pane and agent session', async () => {
    const { executor, herdr } = setup({ turns: [ASK, DONE] });
    const first = context();
    expect(await executor.run(first.ctx)).toMatchObject({ kind: 'question', question: { text: 'Which colour?', detectedBy: 'marker' } });
    expect(herdr.closed).toEqual([]);
    const next = context(job({ status: 'running', executorState: first.saved.at(-1), agentSession: first.sessions[0] }));
    expect(await executor.resume!(next.ctx, 'Blue')).toMatchObject({ kind: 'finished', result: { summary: expect.stringContaining(PR) } });
    expect(herdr.prompts.map((p) => p.text)).toEqual([expect.stringContaining('Paint the shed'), 'Blue']);
    expect(herdr.agentStarts).toHaveLength(1);
  });

  it.each(['parked', 'lost', 'restored'] as const)('resumes the omp session after the pane is %s', async (how) => {
    const { executor, herdr } = setup({ turns: [ASK, DONE] });
    const first = context();
    await executor.run(first.ctx);
    const kept = job({ executorState: first.saved.at(-1), agentSession: first.sessions[0] });
    if (how === 'parked') { await executor.park!(kept); kept.parked = { at: '', from: 'waiting_answer' }; }
    else if (how === 'lost') herdr.killAgent('jh-abcdef12');
    else herdr.restartServer();
    const next = context(kept);
    expect(await executor.resume!(next.ctx, 'Blue')).toMatchObject({ kind: 'finished' });
    expect(herdr.agentStarts[1]).toMatchObject({ kind: 'omp' });
    expect(herdr.agentStarts[1]!.args).toEqual(['--auto-approve', '--resume', first.sessions[0]]);
    expect(herdr.prompts.at(-1)!.text).toContain('Blue');
  });

  it('does not complete on a marker while the native agent is still working', async () => {
    const { executor } = setup({ turns: [{ steps: ['HOPPER_DONE', 'Still working.'], output: ['Which colour?', 'HOPPER_ASK'] }] });
    expect(await executor.run(context().ctx)).toMatchObject({ kind: 'question', question: { text: expect.stringContaining('Which colour?') } });
  });

  it('recovers a lost pane send without confusing the echoed footer with an answer', async () => {
    const { executor, herdr } = setup({ turns: [DONE], dropsPrompts: 1 });
    expect(await executor.run(context().ctx)).toMatchObject({ kind: 'finished' });
    expect(herdr.prompts).toHaveLength(2);
    expect(herdr.prompts[0]!.text).toBe(herdr.prompts[1]!.text);
  });

  it('submits input left unsent rather than pasting the prompt twice', async () => {
    const { executor, herdr } = setup({ turns: [DONE], promptsLeftInInput: 1 });
    expect(await executor.run(context().ctx)).toMatchObject({ kind: 'finished' });
    expect(herdr.texts.filter((t) => t.text.includes('Paint the shed'))).toHaveLength(1);
  });

  it('reattaches to a running omp turn after the daemon restarts', async () => {
    const { executor, herdr } = setup({ turns: [{ steps: ['Painting.'], output: [], end: 'working' }] });
    const first = context();
    const running = executor.run(first.ctx);
    await until(() => herdr.prompts.length === 1);
    first.ac.abort('shutdown');
    await running;
    const nextJob = job({ executorState: first.saved.at(-1), agentSession: first.sessions[0] });
    herdr.addTurns(DONE);
    herdr.wake('jh-abcdef12');
    expect(await executor.canReattach!(nextJob)).toBe(true);
    expect(await executor.reattach!(context(nextJob).ctx)).toMatchObject({ kind: 'finished' });
    expect(herdr.agentStarts).toHaveLength(1);
  });

  it.each([
    { output: ['Cannot continue.', 'HOPPER_FAILED no network'], kind: 'failed' },
    { output: ['HOPPER_BLOCKED', 'for: a maintenance window'], kind: 'wait' },
    { output: ['A proposal.', 'HOPPER_PROPOSAL'], kind: 'report' },
  ])('honors the protocol outcome $kind', async ({ output, kind }) => {
    const { executor } = setup({ turns: [{ output }] });
    expect(await executor.run(context().ctx)).toMatchObject({ kind });
  });

  it('refuses a machine with no herdr using the correct executor name', async () => {
    const { executor } = setup();
    expect(await executor.run({ ...context().ctx, machine: { ...machine, ssh: 'elsewhere', herdr: undefined } })).toEqual({ kind: 'failed', error: 'herdr-omp does not run on local: it runs no herdr; give it another executor' });
  });
});
