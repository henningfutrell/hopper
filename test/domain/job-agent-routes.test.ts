// The `job` caller of the agent routes (issue #3329 part 4): by default it names no model, so model routing's models stay;
// an edited entry's model is the model of its tier; a blocked agent takes its fallback, and why; the tier of the job is
// the model choice it starts on. Pure.
import { describe, expect, it } from 'vitest';
import { DEFAULT_AGENT_ROUTES, isOpenCaller, jobAgentRoutes, jobRouteOf, jobRoutedModels, pickedRoute, resolveAgentRoute, tiersOf, type AgentRoute } from '../../src/domain/agent-routes.ts';
import { DEFAULT_MODEL_ROUTING } from '../../src/domain/model-routing.ts';
import { EMPTY_POLICY, effectivePolicy } from '../../src/domain/routing-policy.ts';

const CLAUDE = { harness: 'claude-code', provider: 'anthropic' };
const edited = (tier: 'cheap' | 'strong', model: string, fallback?: string): AgentRoute =>
  ({ caller: 'job', tier, agent: { ...CLAUDE, model }, ...(fallback ? { fallback: { ...CLAUDE, model: fallback } } : {}), edited: { at: 'x', by: 'admin' } });
const onlySonnet = effectivePolicy({ org: { ...EMPTY_POLICY, version: 1, rules: [{ name: 'ceiling', layer: 'org', on: true, match: {}, guard: { models: ['sonnet'] } }], overrides: [] }, userId: 'u1', work: { labels: [] }, now: new Date('2026-12-14T00:00:00Z') }).guard;

describe('the job caller', () => {
  it('is an open caller with both tiers, and its shipped defaults name no model', () => {
    expect(isOpenCaller('job')).toBe(true);
    expect(tiersOf('job')).toEqual(['cheap', 'strong']);
    expect(DEFAULT_AGENT_ROUTES.filter((r) => r.caller === 'job')).toEqual([{ caller: 'job', tier: 'cheap', agent: CLAUDE }, { caller: 'job', tier: 'strong', agent: CLAUDE }]);
  });

  it('by default leaves model routing\'s models as they are', () => {
    const picks = jobAgentRoutes([]);
    expect(picks.strong).toEqual({ agent: CLAUDE, use: { caller: 'job', tier: 'strong', entry: 'job', source: 'shipped' } });
    expect(jobRoutedModels(DEFAULT_MODEL_ROUTING, picks)).toEqual(DEFAULT_MODEL_ROUTING);
  });

  it('an edited entry\'s model is the model of its tier', () => {
    const picks = jobAgentRoutes([edited('cheap', 'haiku'), edited('strong', 'opus')]);
    const s = jobRoutedModels(DEFAULT_MODEL_ROUTING, picks);
    expect(s.cheap).toEqual({ ...DEFAULT_MODEL_ROUTING.cheap, model: 'haiku' });
    expect(s.strong).toEqual({ ...DEFAULT_MODEL_ROUTING.strong, model: 'opus' });
    expect(picks.cheap.use).toEqual({ caller: 'job', tier: 'cheap', entry: 'job', source: 'edited' });
  });

  it('a blocked agent takes its fallback, and the use says why; blocked with none, the agent stays for the job\'s routing', () => {
    const picks = jobAgentRoutes([edited('strong', 'opus', 'sonnet'), edited('cheap', 'haiku')], onlySonnet);
    expect(picks.strong).toEqual({ agent: { ...CLAUDE, model: 'sonnet' }, use: { caller: 'job', tier: 'strong', entry: 'job', source: 'edited', fallback: { reason: 'the routing policy does not allow model opus' } } });
    expect(picks.cheap.agent.model).toBe('haiku');
    expect(picks.cheap.use.fallback).toBeUndefined();
    expect(pickedRoute(resolveAgentRoute([edited('strong', 'opus', 'sonnet')], 'job', 'strong', {}, onlySonnet)!)).toEqual(picks.strong);
  });

  it('the job\'s route is the one of the model choice it starts on: the strong one with no choice', () => {
    const picks = jobAgentRoutes([edited('cheap', 'haiku')]);
    expect(jobRouteOf(picks, 'cheap')).toEqual({ caller: 'job', tier: 'cheap', entry: 'job', source: 'edited', agent: { ...CLAUDE, model: 'haiku' } });
    expect(jobRouteOf(picks, undefined)).toEqual({ caller: 'job', tier: 'strong', entry: 'job', source: 'shipped', agent: CLAUDE });
  });
});
