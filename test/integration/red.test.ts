// The health list (issue #3341) through the real daemon: failed question-model calls are one red item with a count, which
// clears itself once a call of the questions part is answered; the waiting room watcher's failed runs and a red landing
// batch are red items too; `hopper red` and GET /api/red give the same list, each item with a suggested fix; the knobs are
// read with their defaults, saved by an admin, recorded as `red.settings_changed`, and applied at the next ask. GET
// /api/health (issue #3405) carries the red count and the critical count, and says not ok while a critical item is red.
import { afterEach, describe, expect, it } from 'vitest';
import { perform } from '../../src/cli-operator-call.ts';
import { redCall } from '../../src/cli-operator-red.ts';
import type { RedList, RedSettings } from '../../src/domain/red.ts';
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

const ask = { class: 'supporting' as const, caller: { subsystem: 'questions', actor: { kind: 'hopper' as const } }, callee: { requestedModel: 'sonnet' }, prompt: 'Which branch?' };
const ofSource = (l: RedList, source: string) => l.items.filter((i) => i.source === source);

describe('the health list', () => {
  it('collects the question model, the room watcher and a landing batch, and clears an item once its part works again', async () => {
    const a = await boot();
    const { store, agentCalls } = a.user();
    for (let n = 0; n < 2; n++) await expect(agentCalls.record(ask, async () => { throw new Error('model refused: 429'); })).rejects.toThrow('model refused');

    store.events.append({ type: 'waiting_room.watcher_run_ended', jobId: 'j-watch', data: { outcome: 'failed', acts: 0, dropped: 0, error: 'failed' } });
    store.events.append({ type: 'landing_batch.failed', data: { repo: 'o/r', tested: 'dev', tip: 'a'.repeat(40), pullRequest: 9, url: 'https://github.com/o/r/pull/9', reason: 'checks failed: shard (4)', checks: ['shard (4)'] } });

    const red = (await a.api<RedList>('GET', '/api/red')).body;
    const [question] = ofSource(red, 'agent-call');
    expect(question).toMatchObject({ subsystem: 'questions', count: 2, severity: 'warning', cause: 'The call failed: model refused: 429', fix: { setting: '#settings/questions' } });
    expect(question!.related.agentCallId).toEqual(expect.any(String));
    expect(ofSource(red, 'room-watcher')).toMatchObject([{ related: { jobId: 'j-watch' }, count: 1 }]);
    expect(ofSource(red, 'landing-batch')).toMatchObject([{ subsystem: 'o/r', cause: 'checks failed: shard (4)' }]);
    for (const i of red.items) expect(i.fix.text.length).toBeGreaterThan(0);

    // `hopper red` prints the same list, and exits 1 while an item is red.
    const out: string[] = [];
    const send = async (path: string) => (await a.api('GET', path)).body;
    expect(await perform(redCall([]), send, { out: (t) => out.push(t) })).toBe(1);
    const printed = JSON.parse(out.join('')) as RedList;
    expect(printed.items.filter((i) => i.source !== 'lane').map((i) => i.id)).toEqual(red.items.filter((i) => i.source !== 'lane').map((i) => i.id));
    expect(printed.items.find((i) => i.id === question!.id)).toEqual(question);

    // The next call of the questions part is answered: the item clears itself, and stays listed as cleared.
    expect(await agentCalls.record(ask, async () => ({ value: 'main', text: 'Use main.' }))).toBe('main');
    const after = (await a.api<RedList>('GET', '/api/red')).body;
    expect(ofSource(after, 'agent-call')).toMatchObject([{ id: question!.id, count: 2, clearedAt: expect.any(String) }]);
    expect(after.red).toBe(red.red - 1);
  });

  it('reads its knobs from the database, saved by an admin, and applies them at the next ask', async () => {
    const a = await boot();
    const token = await a.login();
    const { store, agentCalls } = a.user();
    expect((await a.api<RedSettings>('GET', '/api/red-settings')).body).toEqual({ off: [], criticalAt: 3, clearedMinutes: 60, windowHours: 24 });
    await expect(agentCalls.record(ask, async () => { throw new Error('boom'); })).rejects.toThrow('boom');

    const saved = await a.ui<RedSettings>('/ui/api/red-settings', { criticalAt: 1, clearedMinutes: 0 }, { token });
    expect(saved.body).toEqual({ off: [], criticalAt: 1, clearedMinutes: 0, windowHours: 24 });
    expect(ofSource((await a.api<RedList>('GET', '/api/red')).body, 'agent-call')).toMatchObject([{ severity: 'critical' }]);

    await a.ui('/ui/api/red-settings', { off: ['agent-call'] }, { token });
    expect(ofSource((await a.api<RedList>('GET', '/api/red')).body, 'agent-call')).toEqual([]);
    expect(store.events.recent(10, ['red.settings_changed']).map((e) => e.data.to)).toEqual([
      { off: ['agent-call'], criticalAt: 1, clearedMinutes: 0, windowHours: 24 },
      { off: [], criticalAt: 1, clearedMinutes: 0, windowHours: 24 },
    ]);
    for (const bad of [{}, { criticalAt: 0 }, { clearedMinutes: -1 }, { windowHours: 0 }, { off: ['nope'] }, { other: 1 }]) {
      expect((await a.ui('/ui/api/red-settings', bad, { token })).status).toBe(400);
    }
  });

  it('GET /api/health carries the red and critical counts, and is not ok while a critical item is red (issue #3405)', async () => {
    const a = await boot();
    const token = await a.login();
    // A fresh hopper: the first answer starts the read in the background, and a later one carries it.
    await a.api('GET', '/api/health');
    await expect.poll(async () => (await a.api<{ red?: unknown }>('GET', '/api/health')).body.red).toMatchObject({ count: expect.any(Number), critical: expect.any(Number) });
    const first = (await a.api<{ ok: boolean; red: { critical: number } }>('GET', '/api/health')).body;
    expect(first.ok).toBe(first.red.critical === 0);

    await a.ui('/ui/api/red-settings', { criticalAt: 1 }, { token });
    await expect(a.user().agentCalls.record(ask, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    // GET /api/red keeps the summary at once.
    const red = (await a.api<RedList>('GET', '/api/red')).body;
    const critical = red.items.filter((i) => i.clearedAt === undefined && i.severity === 'critical').length;
    expect(critical).toBeGreaterThan(0);
    const health = await a.api<{ ok: boolean; red?: { count: number; critical: number; at: string } }>('GET', '/api/health');
    expect(health.status).toBe(200);
    expect(health.body).toMatchObject({ ok: false, red: { count: red.red, critical, at: red.at } });
  });
});
