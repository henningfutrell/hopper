// The runs, the drafts and the gate router through the agent routes (issue #3329 part 3): a watcher run and a conductor turn
// pick their agent before their job starts (`pick`), and `begin` keeps the entry on the run's record; a claude draft turn
// and a plugin's own call with a tier get the routed agent, take the fallback when it fails, and their record names the
// entry. By default each keeps its own model, as before the map. The real store; the turns and calls doubles.
import { describe, expect, it } from 'vitest';
import { createAgentCalls } from '../../src/agent-calls/recorder.ts';
import type { RoutedAgent } from '../../src/domain/agent-calls.ts';
import type { AgentRoute } from '../../src/domain/agent-routes.ts';
import type { UserStore } from '../../src/domain/ports.ts';
import { EMPTY_POLICY, effectivePolicy } from '../../src/domain/routing-policy.ts';
import { pluginRecordCall } from '../../src/plugins/agent-call.ts';
import type { PluginRoutedAgent } from '../../src/plugins/sdk.ts';
import { draftIssueWith, recordedDraftTurn } from '../../src/run-skills/draft.ts';
import { fixedClock, useTempStore } from '../store/helpers.ts';

const t = useTempStore();
const CLAUDE = { harness: 'claude-code', provider: 'anthropic' };
const EDITED = { at: '2026-12-14T00:00:00.000Z', by: 'admin' };
const onlyHaiku = effectivePolicy({ org: { ...EMPTY_POLICY, version: 1, rules: [{ name: 'ceiling', layer: 'org', on: true, match: {}, guard: { models: ['haiku'] } }], overrides: [] }, userId: 'u1', work: { labels: [] }, now: new Date('2026-12-14T00:00:00Z') }).guard;

function recorder(store: UserStore, guarded = false) {
  let n = 0;
  return createAgentCalls({
    repo: store.agentCalls, settings: () => undefined, clock: fixedClock(), id: () => `call-${++n}`, warn: () => undefined, routes: () => store.agentRoutes.list(),
    ...(guarded ? { guard: () => onlyHaiku } : {}),
  });
}
const put = (store: UserStore, r: Omit<AgentRoute, 'edited'>): void => { store.agentRoutes.put({ ...r, edited: EDITED }); };
const input = { repo: 'acme/widgets', text: 'The export button does nothing.' };
const scope = { repos: ['acme/widgets'] };
const answer = { title: 'Export button does nothing', body: 'The export button does nothing.', labels: [], notes: '' };

describe('a run picks its agent before its job starts (issue #3329 part 3)', () => {
  it('by default: the watcher\'s own model, else none (the job\'s routing); the default entry named', () => {
    const store = t.open(t.url());
    const calls = recorder(store);
    expect(calls.pick({ subsystem: 'room-watcher', tier: 'strong' })).toEqual({ agent: CLAUDE, use: { caller: 'room-watcher', tier: 'strong', entry: 'room-watcher', source: 'default' } });
    expect(calls.pick({ subsystem: 'room-watcher', tier: 'strong', own: { model: 'opus' } })?.agent).toEqual({ ...CLAUDE, model: 'opus' });
    expect(calls.pick({ subsystem: 'conductor:c1', tier: 'strong' })?.use).toMatchObject({ caller: 'conductor:c1', entry: 'conductor:*', source: 'default' });
    expect(calls.pick({ subsystem: 'room-watcher-x', tier: 'strong' })).toBeUndefined();
    store.close();
  });

  it('an edited entry wins over the own model; a blocked agent gives way to its fallback, with why; begin keeps the entry', () => {
    const store = t.open(t.url());
    put(store, { caller: 'conductor:*', tier: 'strong', agent: { ...CLAUDE, model: 'opus', effort: 'high' }, fallback: { ...CLAUDE, model: 'haiku' } });
    const picked = recorder(store).pick({ subsystem: 'conductor:c1', tier: 'strong', own: { model: 'sonnet' } });
    expect(picked).toEqual({ agent: { ...CLAUDE, model: 'opus', effort: 'high' }, use: { caller: 'conductor:c1', tier: 'strong', entry: 'conductor:*', source: 'edited' } });
    const blocked = recorder(store, true).pick({ subsystem: 'conductor:c1', tier: 'strong' });
    expect(blocked).toEqual({ agent: { ...CLAUDE, model: 'haiku' }, use: { caller: 'conductor:c1', tier: 'strong', entry: 'conductor:*', source: 'edited', fallback: { reason: 'the routing policy does not allow model opus' } } });

    recorder(store).begin({ class: 'supporting', caller: { subsystem: 'conductor:c1', actor: { kind: 'hopper' } }, callee: { harness: 'claude', requestedModel: 'haiku' }, scope: { jobId: 'turn-1' }, route: blocked!.use });
    expect(store.agentCalls.get('call-1')).toMatchObject({ outcome: 'started', route: blocked!.use });
    store.close();
  });
});

describe('a claude draft turn through the agent routes (issue #3329 part 3)', () => {
  const routed = (store: UserStore, failing: string[] = []) => {
    const ran: (RoutedAgent | undefined)[] = [];
    const turn = recordedDraftTurn({ calls: recorder(store), callee: { harness: 'claude' }, routed: { own: { model: 'opus' } } }, async (_p, _s, _sig, agent) => {
      ran.push(agent);
      return failing.includes(agent?.model ?? '') ? { error: `claude on this machine: ${agent?.model} is not signed in` } : { answer, model: `claude-${agent?.model}` };
    });
    return { turn, ran };
  };

  it('by default the turn runs on its own model, and the record names the issue-drafts entry', async () => {
    const store = t.open(t.url());
    const { turn, ran } = routed(store);
    expect(await draftIssueWith(turn, input, scope, new AbortController().signal)).toMatchObject({ model: 'claude-opus' });
    expect(ran).toEqual([{ ...CLAUDE, model: 'opus' }]);
    expect(store.agentCalls.get('call-1')).toMatchObject({ caller: { subsystem: 'issue-drafts' }, callee: { ...CLAUDE, requestedModel: 'opus' }, route: { entry: 'issue-drafts', source: 'default' }, outcome: 'answered' });
    store.close();
  });

  it('an edited entry picks the model; when it fails the fallback runs, and the record says why', async () => {
    const store = t.open(t.url());
    put(store, { caller: 'issue-drafts', tier: 'strong', agent: { ...CLAUDE, model: 'sonnet', effort: 'low' }, fallback: { ...CLAUDE, model: 'haiku' } });
    const { turn, ran } = routed(store, ['sonnet']);
    expect(await draftIssueWith(turn, input, scope, new AbortController().signal)).toMatchObject({ model: 'claude-haiku' });
    expect(ran.map((a) => a?.model)).toEqual(['sonnet', 'haiku']);
    expect(store.agentCalls.get('call-1')).toMatchObject({
      callee: { requestedModel: 'haiku' }, outcome: 'answered',
      route: { entry: 'issue-drafts', source: 'edited', fallback: { reason: 'sonnet failed: claude on this machine: sonnet is not signed in' } },
    });
    store.close();
  });

  it('a turn of another provider is not routed: no agent, no route', async () => {
    const store = t.open(t.url());
    const ran: (RoutedAgent | undefined)[] = [];
    const turn = recordedDraftTurn({ calls: recorder(store), callee: { harness: 'codex' } }, async (_p, _s, _sig, agent) => { ran.push(agent); return { answer }; });
    await draftIssueWith(turn, input, scope, new AbortController().signal);
    expect(ran).toEqual([undefined]);
    expect(store.agentCalls.get('call-1')?.route).toBeUndefined();
    store.close();
  });
});

describe('a plugin\'s own call with a tier (issue #3329 part 3)', () => {
  it('by default its own model under plugin:*; an edited plugin:<id> entry picks it, its fallback on a failure', async () => {
    const store = t.open(t.url());
    const ran: (PluginRoutedAgent | undefined)[] = [];
    const record = pluginRecordCall({ plugin: 'gate-router', calls: recorder(store) });
    const call = (failing: string[] = []) => record({ prompt: '{}', harness: 'claude-code', model: 'haiku', tier: 'cheap' }, async (_s, agent) => {
      ran.push(agent);
      if (failing.includes(agent?.model ?? '')) throw new Error(`exit code 1 (${agent?.model})`);
      return { value: agent?.model, model: `claude-${agent?.model}` };
    });
    expect(await call()).toBe('haiku');
    expect(store.agentCalls.get('call-1')).toMatchObject({ caller: { subsystem: 'plugin:gate-router' }, route: { entry: 'plugin:*', source: 'default' } });

    put(store, { caller: 'plugin:gate-router', tier: 'cheap', agent: { ...CLAUDE, model: 'sonnet', effort: 'medium' }, fallback: { ...CLAUDE, model: 'haiku' } });
    expect(await call(['sonnet'])).toBe('haiku');
    expect(ran.slice(1)).toEqual([{ model: 'sonnet', effort: 'medium' }, { model: 'haiku' }]);
    expect(store.agentCalls.get('call-2')).toMatchObject({ route: { entry: 'plugin:gate-router', source: 'edited', fallback: { reason: 'sonnet failed: exit code 1 (sonnet)' } }, outcome: 'answered' });

    // No tier, or another harness: not routed.
    await record({ prompt: '{}', harness: 'codex', tier: 'cheap' }, async (_s, agent) => { ran.push(agent); return { value: 1 }; });
    expect(ran.at(-1)).toBeUndefined();
    expect(store.agentCalls.get('call-3')?.route).toBeUndefined();
    store.close();
  });
});
