// Agent routes (issue #3329): the shipped defaults resolve to what each caller ran before the map; an edited entry wins; a
// plugin with no entry of its own takes `plugin:*`; the routing policy's guardrails block an agent and its fallback; the map
// Settings shows lists every caller's tiers. Pure.
import { describe, expect, it } from 'vitest';
import { AGENT_CHOICE, agentRouteMap, DEFAULT_AGENT_ROUTES, guardBlocks, isAgentRouteCaller, isOpenCaller, resolveAgentRoute, runRoutingPolicy, tiersOf, type AgentRoute } from '../../src/domain/agent-routes.ts';
import { EMPTY_POLICY, effectivePolicy, type PolicyRule } from '../../src/domain/routing-policy.ts';

const CLAUDE = { harness: 'claude-code', provider: 'anthropic' };
const guardOf = (guard: PolicyRule['guard']) =>
  effectivePolicy({ org: { ...EMPTY_POLICY, version: 1, rules: [{ name: 'ceiling', layer: 'org', on: true, match: {}, ...(guard ? { guard } : {}) }], overrides: [] }, userId: 'u1', work: { labels: [] }, now: new Date('2026-12-14T00:00:00Z') }).guard;

describe('resolveAgentRoute', () => {
  it('resolves the shipped defaults to what each caller ran before: Haiku for fencing, triage and the TL;DR', () => {
    for (const caller of ['fencing', 'fencing:proxy-read', 'fencing:comment', 'triage', 'tldr']) {
      expect(resolveAgentRoute([], caller, 'cheap', { model: 'haiku' })).toEqual({
        agent: { ...CLAUDE, model: 'haiku' }, use: { caller, tier: 'cheap', entry: caller, source: 'shipped' },
      });
    }
    // the completion review's model is its own setting's; a plugin's is its ask's, else the tier's
    expect(resolveAgentRoute([], 'completion-review', 'strong', { model: 'opus' })?.agent).toEqual({ ...CLAUDE, model: 'opus' });
    expect(resolveAgentRoute([], 'plugin:grader', 'strong', { model: 'sonnet', effort: 'high' })).toEqual({
      agent: { ...CLAUDE, model: 'sonnet', effort: 'high' }, use: { caller: 'plugin:grader', tier: 'strong', entry: 'plugin:*', source: 'shipped' },
    });
    expect(resolveAgentRoute([], 'plugin:grader', 'cheap')?.agent.model).toBe('haiku');
    expect(resolveAgentRoute([], 'questions', 'cheap')).toBeUndefined();
  });

  it('an escalation level takes its kind\'s entry, questions:* or review:*, on its own model; its own entry wins (part 2)', () => {
    expect(resolveAgentRoute([], 'questions:level-1', 'strong', { model: 'opus' })).toEqual({
      agent: { ...CLAUDE, model: 'opus' }, use: { caller: 'questions:level-1', tier: 'strong', entry: 'questions:*', source: 'shipped' },
    });
    expect(resolveAgentRoute([], 'review:level-2', 'strong', { model: 'sonnet' })?.use.entry).toBe('review:*');
    const own: AgentRoute = { caller: 'review:level-2', tier: 'strong', agent: { ...CLAUDE, model: 'haiku' }, edited: { at: 'x', by: 'admin' } };
    expect(resolveAgentRoute([own], 'review:level-2', 'strong', { model: 'sonnet' })).toMatchObject({ agent: { model: 'haiku' }, use: { entry: 'review:level-2', source: 'edited' } });
    expect(isAgentRouteCaller('questions:level-1')).toBe(true);
    expect(isAgentRouteCaller('review:*')).toBe(true);
    expect(isAgentRouteCaller('questions:a b')).toBe(false);
    expect(tiersOf('questions:level-1')).toEqual(['strong']);
    expect(tiersOf('review:level-1')).toEqual(['strong']);
  });

  it('takes a kept entry: a seeded one is `default`, an admin\'s `edited`; a plugin\'s own entry over plugin:*', () => {
    const kept = ([
      ...DEFAULT_AGENT_ROUTES,
      { caller: 'triage', tier: 'cheap', agent: { ...CLAUDE, model: 'sonnet', effort: 'low' }, fallback: { ...CLAUDE, model: 'haiku' }, edited: { at: '2026-12-14T00:00:00Z', by: 'admin' } },
      { caller: 'plugin:grader', tier: 'cheap', agent: { ...CLAUDE, model: 'opus' }, edited: { at: '2026-12-14T00:00:00Z', by: 'admin' } },
    ] as AgentRoute[]).filter((r, i, all) => all.findLastIndex((x) => x.caller === r.caller && x.tier === r.tier) === i);
    expect(resolveAgentRoute(kept, 'tldr', 'cheap', { model: 'haiku' })?.use.source).toBe('default');
    expect(resolveAgentRoute(kept, 'triage', 'cheap', { model: 'haiku' })).toEqual({
      agent: { ...CLAUDE, model: 'sonnet', effort: 'low' }, fallback: { ...CLAUDE, model: 'haiku' }, use: { caller: 'triage', tier: 'cheap', entry: 'triage', source: 'edited' },
    });
    expect(resolveAgentRoute(kept, 'plugin:grader', 'cheap', { model: 'haiku' })).toMatchObject({ agent: { model: 'opus' }, use: { entry: 'plugin:grader', source: 'edited' } });
    expect(resolveAgentRoute(kept, 'plugin:other', 'cheap', { model: 'haiku' })).toMatchObject({ agent: { model: 'haiku' }, use: { entry: 'plugin:*', source: 'default' } });
  });

  it('stays inside the routing policy\'s guardrails: a model or an effort they do not allow is blocked, a blocked fallback left out', () => {
    const route: AgentRoute = { caller: 'triage', tier: 'cheap', agent: { ...CLAUDE, model: 'opus', effort: 'max' }, fallback: { ...CLAUDE, model: 'haiku' }, edited: { at: 'x', by: 'a' } };
    const onlyCheap = guardOf({ models: ['haiku', 'sonnet'] });
    expect(resolveAgentRoute([route], 'triage', 'cheap', {}, onlyCheap)).toMatchObject({ blocked: 'the routing policy does not allow model opus', fallback: { model: 'haiku' } });
    const capped = guardOf({ maxEffort: { 'opus*': 'high' } });
    expect(guardBlocks(capped, { ...CLAUDE, model: 'opus', effort: 'max' })).toBe('the routing policy caps the effort of opus at high');
    expect(guardBlocks(capped, { ...CLAUDE, model: 'opus', effort: 'high' })).toBeUndefined();
    const none = resolveAgentRoute([route], 'triage', 'cheap', {}, guardOf({ models: ['sonnet'] }));
    expect(none?.blocked).toBe('the routing policy does not allow model opus');
    expect(none?.fallback).toBeUndefined();
    expect(resolveAgentRoute([route], 'triage', 'cheap', {}, guardOf(undefined))?.blocked).toBeUndefined();
  });
});

describe('the map Settings shows', () => {
  it('lists each caller\'s tiers, a kept entry over the shipped default, and a plugin\'s own entry', () => {
    const map = agentRouteMap([{ caller: 'plugin:grader', tier: 'strong', agent: { ...CLAUDE, model: 'opus' }, edited: { at: 'x', by: 'a' } }]);
    expect(map.map((r) => `${r.caller}/${r.tier}/${r.source}`)).toEqual([
      'fencing/cheap/shipped', 'fencing:proxy-read/cheap/shipped', 'fencing:comment/cheap/shipped', 'triage/cheap/shipped', 'tldr/cheap/shipped',
      'completion-review/strong/shipped', 'plugin:*/cheap/shipped', 'plugin:*/strong/shipped', 'questions:*/strong/shipped', 'review:*/strong/shipped',
      'room-watcher/strong/shipped', 'conductor:*/strong/shipped', 'issue-drafts/strong/shipped', 'job/cheap/shipped', 'job/strong/shipped', 'plugin:grader/strong/edited',
    ]);
  });

  it('takes the known callers, one plugin\'s, and the local harness only', () => {
    expect(['triage', 'plugin:*', 'plugin:my-grader', 'job'].every(isAgentRouteCaller)).toBe(true);
    expect(['questions', 'jobs', 'plugin:', 'nope'].some(isAgentRouteCaller)).toBe(false);
    expect(tiersOf('tldr')).toEqual(['cheap']);
    expect(tiersOf('plugin:x')).toEqual(['cheap', 'strong']);
    expect(AGENT_CHOICE.safeParse({ ...CLAUDE, model: 'claude-sonnet-5-5[1m]', effort: 'high' }).success).toBe(true);
    expect(AGENT_CHOICE.safeParse({ harness: 'api', provider: 'anthropic', model: 'x' }).success).toBe(false);
    expect(AGENT_CHOICE.safeParse({ ...CLAUDE, model: 'x', apiKey: 'k' }).success).toBe(false);
  });
});

describe('runs and drafts (issue #3329 part 3)', () => {
  it('a run\'s caller is open: with no model named, none is named and the job\'s routing picks it; its own model fills it', () => {
    expect(isOpenCaller('room-watcher')).toBe(true);
    expect(isOpenCaller('conductor:c1')).toBe(true);
    expect(isOpenCaller('issue-drafts')).toBe(false);
    expect(isOpenCaller('tldr')).toBe(false);
    expect(resolveAgentRoute([], 'room-watcher', 'strong')).toEqual({ agent: CLAUDE, use: { caller: 'room-watcher', tier: 'strong', entry: 'room-watcher', source: 'shipped' } });
    expect(resolveAgentRoute([], 'room-watcher', 'strong', { model: 'opus' })?.agent).toEqual({ ...CLAUDE, model: 'opus' });
    expect(resolveAgentRoute([], 'conductor:c1', 'strong')).toMatchObject({ agent: CLAUDE, use: { caller: 'conductor:c1', entry: 'conductor:*' } });
    // A closed caller with no model named still takes the tier's.
    expect(resolveAgentRoute([], 'issue-drafts', 'strong')?.agent.model).toBe('sonnet');
  });

  it('a conductor\'s own entry wins over conductor:*; the map takes conductor:<id> and lists the new callers', () => {
    const own: AgentRoute = { caller: 'conductor:c1', tier: 'strong', agent: { ...CLAUDE, model: 'opus', effort: 'high' }, edited: { at: '2026-12-14T00:00:00.000Z', by: 'admin' } };
    expect(resolveAgentRoute([own], 'conductor:c1', 'strong')).toMatchObject({ agent: { model: 'opus', effort: 'high' }, use: { entry: 'conductor:c1', source: 'edited' } });
    expect(resolveAgentRoute([own], 'conductor:c2', 'strong')?.use.entry).toBe('conductor:*');
    expect(isAgentRouteCaller('conductor:3f2a-11')).toBe(true);
    expect(tiersOf('conductor:c1')).toEqual(['strong']);
    expect(agentRouteMap([]).map((e) => e.caller)).toEqual(expect.arrayContaining(['room-watcher', 'conductor:*', 'issue-drafts']));
  });

  it('the guardrails check only a named model: an open agent passes, the job\'s routing applies them', () => {
    expect(guardBlocks(guardOf({ models: ['haiku'] }), CLAUDE)).toBeUndefined();
  });

  it('runRoutingPolicy: the model as frontier and efficient, the effort; neither, none', () => {
    expect(runRoutingPolicy('opus', 'high')).toEqual({ routingPolicy: { prefer: { frontier: 'opus', efficient: 'opus', effort: 'high' } } });
    expect(runRoutingPolicy(undefined, 'low')).toEqual({ routingPolicy: { prefer: { effort: 'low' } } });
    expect(runRoutingPolicy('sonnet', 'loud')).toEqual({ routingPolicy: { prefer: { frontier: 'sonnet', efficient: 'sonnet' } } });
    expect(runRoutingPolicy(undefined, undefined)).toEqual({});
  });
});
