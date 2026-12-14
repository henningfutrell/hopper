// The agent routes through the recorded agent-call API (issue #3329): a fresh store holds the shipped defaults, and a caller
// that names its tier runs on what they say — what it ran before —; an edited entry changes the model and effort the call
// runs on; a failing agent, or one the routing policy does not allow, gives way to the entry's fallback, recorded with why;
// each record says which entry picked its agent; a plugin names a tier only. The real store, the `claude` CLI a double.
import { describe, expect, it } from 'vitest';
import { createAgentCalls } from '../../src/agent-calls/recorder.ts';
import { routeGuard } from '../../src/agent-calls/route-guard.ts';
import { DEFAULT_AGENT_ROUTES } from '../../src/domain/agent-routes.ts';
import type { UserStore } from '../../src/domain/ports.ts';
import { EMPTY_POLICY } from '../../src/domain/routing-policy.ts';
import { createClaudeTriageWriter } from '../../src/fencing/model.ts';
import { pluginAgentCall } from '../../src/plugins/agent-call.ts';
import type { claudePrint, ClaudePrintOptions } from '../../src/plugins/claude-print.ts';
import { fixedClock, useTempStore } from '../store/helpers.ts';

const t = useTempStore();
const CLAUDE = { harness: 'claude-code', provider: 'anthropic' };
const TRIAGE = { summary: 'A fix.', flags: [], rank: 3, reason: 'Small.' };
const EDITED = { at: '2026-12-14T00:00:00.000Z', by: 'admin' };

/** A print runner that fails for the models in `failing`, and keeps what it was asked. */
function fakePrint(said: Record<string, unknown>, failing: string[] = []) {
  const asked: ClaudePrintOptions[] = [];
  const print = (async (options: ClaudePrintOptions) => {
    asked.push(options);
    return failing.includes(options.model) ? { error: `claude exited 1: ${options.model} is not signed in` } : { ...said, model: `claude-${options.model}` };
  }) as unknown as typeof claudePrint;
  return { print, asked };
}

/** One id sequence per store: a second recorder of the same store goes on from the first's. */
const counters = new WeakMap<UserStore, { n: number }>();
function recorder(store: UserStore, guard?: Parameters<typeof createAgentCalls>[0]['guard']) {
  const c = counters.get(store) ?? { n: 0 };
  counters.set(store, c);
  return createAgentCalls({ repo: store.agentCalls, settings: () => undefined, clock: fixedClock(), id: () => `call-${++c.n}`, warn: () => undefined, routes: () => store.agentRoutes.list(), ...(guard ? { guard } : {}) });
}

const triage = (store: UserStore, print: typeof claudePrint, guard?: Parameters<typeof recorder>[1]) =>
  createClaudeTriageWriter({ cwd: '/w', calls: recorder(store, guard), print })('Rank this.', new AbortController().signal);

describe('agent routes, resolved by the recorded agent-call API (issue #3329)', () => {
  it('a fresh store holds the shipped defaults; a call runs on them, as before, and its record names the entry', async () => {
    const store = t.open(t.url());
    expect(store.agentRoutes.list()).toHaveLength(DEFAULT_AGENT_ROUTES.length);
    expect(store.agentRoutes.list()).toEqual(expect.arrayContaining([...DEFAULT_AGENT_ROUTES]));
    const { print, asked } = fakePrint(TRIAGE);
    expect(await triage(store, print)).toMatchObject({ rank: 3, model: 'claude-haiku' });
    expect(asked.map((o) => [o.model, o.effort])).toEqual([['haiku', undefined]]);
    expect(store.agentCalls.get('call-1')).toMatchObject({
      caller: { subsystem: 'triage' }, callee: { ...CLAUDE, requestedModel: 'haiku', model: 'claude-haiku' }, outcome: 'answered',
      route: { caller: 'triage', tier: 'cheap', entry: 'triage', source: 'default' },
    });
    store.close();
  });

  it('an edited entry changes the model and effort the call runs on; a reset puts the default back', async () => {
    const store = t.open(t.url());
    store.agentRoutes.put({ caller: 'triage', tier: 'cheap', agent: { ...CLAUDE, model: 'sonnet', effort: 'low' }, edited: EDITED });
    const { print, asked } = fakePrint(TRIAGE);
    await triage(store, print);
    expect(asked.map((o) => [o.model, o.effort])).toEqual([['sonnet', 'low']]);
    expect(store.agentCalls.get('call-1')).toMatchObject({ callee: { requestedModel: 'sonnet', effort: 'low' }, route: { entry: 'triage', source: 'edited' } });
    expect(store.agentCalls.get('call-1')?.route?.fallback).toBeUndefined();

    store.agentRoutes.reset('triage', 'cheap');
    expect(store.agentRoutes.list().find((r) => r.caller === 'triage')).toEqual(DEFAULT_AGENT_ROUTES.find((r) => r.caller === 'triage'));
    store.close();
  });

  it('a failing agent gives way to the fallback: one record, the fallback as callee, and why', async () => {
    const store = t.open(t.url());
    store.agentRoutes.put({ caller: 'triage', tier: 'cheap', agent: { ...CLAUDE, model: 'opus' }, fallback: { ...CLAUDE, model: 'haiku' }, edited: EDITED });
    const { print, asked } = fakePrint(TRIAGE, ['opus']);
    expect(await triage(store, print)).toMatchObject({ rank: 3, model: 'claude-haiku' });
    expect(asked.map((o) => o.model)).toEqual(['opus', 'haiku']);
    expect(store.agentCalls.list()).toHaveLength(1);
    expect(store.agentCalls.get('call-1')).toMatchObject({
      outcome: 'answered', callee: { ...CLAUDE, requestedModel: 'haiku', model: 'claude-haiku' },
      route: { caller: 'triage', tier: 'cheap', entry: 'triage', source: 'edited', fallback: { reason: 'opus failed: claude exited 1: opus is not signed in' } },
    });

    // the fallback fails too: the call fails, recorded with both
    const both = fakePrint(TRIAGE, ['opus', 'haiku']);
    expect(await triage(store, both.print)).toEqual({ error: 'claude exited 1: haiku is not signed in' });
    expect(store.agentCalls.get('call-2')).toMatchObject({ outcome: 'error', route: { fallback: { reason: expect.stringContaining('opus failed') } } });
    store.close();
  });

  it('an agent the routing policy does not allow is not asked: the fallback is, and the record says why', async () => {
    const store = t.open(t.url());
    store.agentRoutes.put({ caller: 'triage', tier: 'cheap', agent: { ...CLAUDE, model: 'opus' }, fallback: { ...CLAUDE, model: 'haiku' }, edited: EDITED });
    const org = { ...EMPTY_POLICY, version: 1, rules: [{ name: 'cheap-only', layer: 'org' as const, on: true, match: {}, guard: { models: ['haiku', 'sonnet'] } }], overrides: [] };
    const guard = routeGuard({ org: () => org, user: () => undefined, userId: 'u1', now: () => new Date('2026-12-14T00:00:00Z') });
    const { print, asked } = fakePrint(TRIAGE);
    await triage(store, print, guard);
    expect(asked.map((o) => o.model)).toEqual(['haiku']);
    expect(store.agentCalls.get('call-1')).toMatchObject({ callee: { requestedModel: 'haiku' }, route: { fallback: { reason: 'the routing policy does not allow model opus' } } });

    // no fallback it allows: the call fails without a run
    store.agentRoutes.put({ caller: 'triage', tier: 'cheap', agent: { ...CLAUDE, model: 'opus' }, edited: EDITED });
    const none = fakePrint(TRIAGE);
    expect(await triage(store, none.print, guard)).toEqual({ error: 'no agent may answer triage (cheap): the routing policy does not allow model opus' });
    expect(none.asked).toEqual([]);
    expect(store.agentCalls.get('call-2')).toMatchObject({ outcome: 'error', route: { entry: 'triage', source: 'edited' } });
    store.close();
  });

  it('a plugin names a tier only: plugin:* picks its agent, a plugin\'s own entry over it', async () => {
    const store = t.open(t.url());
    const SCHEMA = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };
    const { print, asked } = fakePrint({ ok: true });
    const call = pluginAgentCall({ plugin: 'grader', cwd: '/s', userEnv: {}, calls: recorder(store), print });
    expect(await call({ prompt: 'Grade.', tier: 'strong', jsonSchema: SCHEMA })).toEqual({ output: { ok: true }, model: 'claude-sonnet' });
    expect(store.agentCalls.get('call-1')).toMatchObject({ caller: { subsystem: 'plugin:grader' }, route: { caller: 'plugin:grader', tier: 'strong', entry: 'plugin:*', source: 'default' } });

    store.agentRoutes.put({ caller: 'plugin:grader', tier: 'strong', agent: { ...CLAUDE, model: 'opus', effort: 'high' }, edited: EDITED });
    const again = pluginAgentCall({ plugin: 'grader', cwd: '/s', userEnv: {}, calls: recorder(store), print });
    await again({ prompt: 'Grade.', tier: 'strong', model: 'haiku', jsonSchema: SCHEMA });
    expect(asked.map((o) => [o.model, o.effort])).toEqual([['sonnet', undefined], ['opus', 'high']]);
    expect(store.agentCalls.get('call-2')).toMatchObject({ callee: { requestedModel: 'opus', effort: 'high' }, route: { entry: 'plugin:grader', source: 'edited' } });
    store.close();
  });

  it('with recording off, the map still picks the agent and its fallback', async () => {
    const store = t.open(t.url());
    store.agentRoutes.put({ caller: 'triage', tier: 'cheap', agent: { ...CLAUDE, model: 'opus' }, fallback: { ...CLAUDE, model: 'haiku' }, edited: EDITED });
    const calls = createAgentCalls({ repo: store.agentCalls, settings: () => ({ on: false }), clock: fixedClock(), warn: () => undefined, routes: () => store.agentRoutes.list() });
    const { print, asked } = fakePrint(TRIAGE, ['opus']);
    expect(await createClaudeTriageWriter({ cwd: '/w', calls, print })('Rank.', new AbortController().signal)).toMatchObject({ rank: 3 });
    expect(asked.map((o) => o.model)).toEqual(['opus', 'haiku']);
    expect(store.agentCalls.list()).toEqual([]);
    store.close();
  });
});
