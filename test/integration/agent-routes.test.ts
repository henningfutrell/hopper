// The agent routes (issue #3329) through the real daemon: read with the shipped defaults, one entry saved by an admin and
// read back, recorded as `agent_routes.changed`, applied to the user's next routed call; a reset puts the default back; a
// caller, a tier or a harness the map does not take is refused.
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRoutesView } from '../../src/http/ui/agent-routes.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.stop()));
  for (const c of cleanups.splice(0)) c();
});

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  return a;
}

const CLAUDE = { harness: 'claude-code', provider: 'anthropic' };
const ask = { class: 'supporting' as const, caller: { subsystem: 'tldr', actor: { kind: 'hopper' as const } }, callee: {}, prompt: 'Sum up.', route: { tier: 'cheap' as const, own: { model: 'haiku' } } };
const entry = (v: AgentRoutesView, caller: string, tier: string) => v.routes.find((r) => r.caller === caller && r.tier === tier);

describe('the agent routes', () => {
  it('are read, saved by an admin, kept, applied to the next call, recorded and reset', async () => {
    const a = await boot();
    const token = await a.login();
    const read = (await a.api<AgentRoutesView>('GET', '/api/agent-routes')).body;
    expect(entry(read, 'tldr', 'cheap')).toEqual({ caller: 'tldr', tier: 'cheap', agent: { ...CLAUDE, model: 'haiku' }, source: 'default' });
    expect(read.tierModels).toEqual({ cheap: 'haiku', strong: 'sonnet' });

    const saved = await a.ui<AgentRoutesView>('/ui/api/agent-routes', { caller: 'tldr', tier: 'cheap', agent: { ...CLAUDE, model: 'sonnet', effort: 'low' }, fallback: { ...CLAUDE, model: 'haiku' } }, { token });
    expect(saved.status).toBe(200);
    expect(entry(saved.body, 'tldr', 'cheap')).toMatchObject({ agent: { ...CLAUDE, model: 'sonnet', effort: 'low' }, fallback: { ...CLAUDE, model: 'haiku' }, source: 'edited', edited: { by: expect.any(String) } });
    expect(entry((await a.api<AgentRoutesView>('GET', '/api/agent-routes')).body, 'tldr', 'cheap')?.source).toBe('edited');

    const { store, agentCalls } = a.user();
    const ran: (string | undefined)[] = [];
    expect(await agentCalls.record(ask, async (_s, agent) => { ran.push(agent?.model); return { value: 'ok', text: 'ok' }; })).toBe('ok');
    expect(ran).toEqual(['sonnet']);
    expect(store.agentCalls.list()[0]).toMatchObject({ callee: { requestedModel: 'sonnet', effort: 'low' }, route: { caller: 'tldr', tier: 'cheap', entry: 'tldr', source: 'edited' } });
    expect(store.events.recent(10, ['agent_routes.changed']).map((e) => e.data)).toEqual([{
      caller: 'tldr', tier: 'cheap', from: { agent: { ...CLAUDE, model: 'haiku' } },
      to: { agent: { ...CLAUDE, model: 'sonnet', effort: 'low' }, fallback: { ...CLAUDE, model: 'haiku' } }, reset: false, by: expect.any(String),
    }]);

    const reset = await a.ui<AgentRoutesView>('/ui/api/agent-routes', { caller: 'tldr', tier: 'cheap', reset: true }, { token });
    expect(entry(reset.body, 'tldr', 'cheap')).toEqual({ caller: 'tldr', tier: 'cheap', agent: { ...CLAUDE, model: 'haiku' }, source: 'default' });
    expect(store.events.recent(10, ['agent_routes.changed'])).toHaveLength(2);

    const plugin = await a.ui<AgentRoutesView>('/ui/api/agent-routes', { caller: 'plugin:grader', tier: 'strong', agent: { ...CLAUDE, model: 'opus' } }, { token });
    expect(entry(plugin.body, 'plugin:grader', 'strong')?.source).toBe('edited');

    for (const bad of [
      { caller: 'questions', tier: 'cheap', agent: CLAUDE }, { caller: 'tldr', tier: 'strong', agent: CLAUDE }, { caller: 'tldr', tier: 'cheap', agent: { harness: 'api', provider: 'anthropic' } },
      { caller: 'tldr', tier: 'cheap', agent: { ...CLAUDE, apiKey: 'k' } }, { caller: 'tldr', tier: 'cheap' }, {},
    ]) {
      expect((await a.ui('/ui/api/agent-routes', bad, { token })).status).toBe(400);
    }
  });
});
