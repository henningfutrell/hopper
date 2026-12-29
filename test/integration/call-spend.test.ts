// Spend by caller and class (issue #3321): GET /api/usage/tokens and GET /api/usage/financials group by caller and by class,
// with the supporting agent-call records outside the token ledger as rows of their own; a helper run's job counts as its
// helper's supporting call; a supporting call whose provider reported no use is unknown, never zero; a job's tokens list the
// supporting calls made for it; each usage event names its caller and class. The other groups and their totals do not change,
// and no call counts twice. Real daemon and database.
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentCallClass, AgentCallUse } from '../../src/domain/agent-calls.ts';
import type { FinancialsView } from '../../src/domain/financials.ts';
import type { JobTokenView, TokenRollupRow, TokenTotals } from '../../src/domain/token-usage.ts';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  return a;
}

const OPUS = 'claude-opus-5-5';
const use = (input: number, at: string) => ({ models: [{ model: OPUS, turns: 1, input, output: 0, cacheRead: 0, cacheWrite: 0 }], first: at, last: at });
const sum = (rows: readonly { input: number }[]): number => rows.reduce((s, r) => s + r.input, 0);
const byKey = <T extends { key: string }>(rows: readonly T[]): Record<string, T> => Object.fromEntries(rows.map((r) => [r.key, r]));

interface Rollup { total: TokenTotals; ledgerTotal?: TokenTotals; supportingCalls?: TokenTotals; groups: TokenRollupRow[] }

describe('spend by caller and class (issue #3321)', () => {
  it('splits job calls from supporting calls, names each caller, counts helper runs as supporting, and keeps the other totals', async () => {
    const a = await boot();
    const at = new Date(Date.now() - 3_600_000).toISOString(), ended = new Date(Date.now() - 3_000_000).toISOString();
    const shop = await a.pull({ op: 'echo' }, { title: 'Fix the cart', repo: 'acme/shop' });
    const watcher = await a.pull({ op: 'echo' }, { title: 'Watch the room', labels: ['hopper:room-watcher'] });
    const turn = await a.pull({ op: 'echo' }, { title: 'A conductor turn', labels: ['hopper:conductor'] });
    const { store } = a.user();
    store.tokenLedger.put(shop.id, 's1', use(1_000_000, at), { readAt: at });
    store.tokenLedger.put(watcher.id, 's2', use(200_000, at), { readAt: at });
    store.tokenLedger.put(turn.id, 's3', use(100_000, at), { readAt: at });
    const record = (id: string, cls: AgentCallClass, subsystem: string, jobId: string | undefined, u?: AgentCallUse, finished = true) => {
      store.agentCalls.start({ id, class: cls, caller: { subsystem, actor: { kind: 'hopper' } }, callee: { model: OPUS }, scope: jobId ? { jobId } : {}, startedAt: at, deadlineAt: ended });
      if (finished) store.agentCalls.finish(id, { endedAt: ended, outcome: 'answered', ...(u ? { use: u } : {}) });
    };
    record('c-question', 'supporting', 'questions:first', shop.id, { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 9 });
    record('c-jev', 'supporting', 'jev:intake-order', undefined);
    record('c-plugin', 'supporting', 'plugin:gate', undefined, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0.05 });
    // Counted by the ledger already: a helper run's own record, a job's run record. A call still running is not counted yet.
    record('c-watcher', 'supporting', 'room-watcher', watcher.id, { input: 999_999, output: 0, cacheRead: 0, cacheWrite: 0 });
    record('c-turn', 'supporting', 'conductor:night', turn.id);
    record('c-run', 'job', 'job', shop.id, { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 });
    record('c-open', 'supporting', 'tldr', shop.id, undefined, false);

    const repo = (await a.api<Rollup>('GET', '/api/usage/tokens?by=repo')).body;
    expect(repo.total.input).toBe(1_300_000);
    expect(repo.ledgerTotal).toBeUndefined();

    const cls = (await a.api<Rollup>('GET', '/api/usage/tokens?by=class')).body;
    const classes = byKey(cls.groups);
    expect(Object.keys(classes).sort()).toEqual(['job', 'supporting']);
    expect(classes.job).toMatchObject({ input: 1_000_000, jobs: 1 });
    expect(classes.supporting).toMatchObject({ input: 400_000, jobs: 3, unknownCalls: 1 });
    expect(sum(cls.groups)).toBe(cls.total.input);
    expect(cls.ledgerTotal!.input).toBe(repo.total.input);
    expect(cls.total.input).toBe(cls.ledgerTotal!.input + cls.supportingCalls!.input);
    expect(cls.total.input).toBe(1_400_000);
    expect(cls.total).not.toHaveProperty('costUsd');

    const callers = byKey((await a.api<Rollup>('GET', '/api/usage/tokens?by=caller')).body.groups);
    expect(Object.keys(callers).sort()).toEqual(['conductor:night', 'jev:intake-order', 'job', 'plugin:gate', 'questions:first', 'room-watcher']);
    expect(callers['room-watcher']).toMatchObject({ input: 200_000 });
    expect(callers['jev:intake-order']).toMatchObject({ input: 0, unknownCalls: 1 });
    // A call that reported only a cost is a call with no tokens, not one of unknown use.
    expect(callers['plugin:gate']).toMatchObject({ input: 0, turns: 1 });
    expect(callers['plugin:gate']!.unknownCalls).toBeUndefined();
    expect(callers['questions:first']).toMatchObject({ input: 100_000 });

    const split = byKey((await a.api<Rollup>('GET', '/api/usage/tokens?by=repo&split=class')).body.groups);
    expect(byKey(split['acme/shop']!.parts!)).toMatchObject({ job: { input: 1_000_000 }, supporting: { input: 100_000 } });

    const shopTokens = (await a.api<JobTokenView>('GET', `/api/jobs/${shop.id}/tokens`)).body;
    expect(shopTokens.total.input).toBe(1_000_000);
    expect(shopTokens.calls).toMatchObject({ own: { input: 1_000_000 }, supporting: { input: 100_000, calls: [{ id: 'c-question', caller: 'questions:first', tokens: 100_000 }] }, together: { input: 1_100_000 } });
    expect((await a.api<JobTokenView>('GET', `/api/jobs/${watcher.id}/tokens`)).body.calls).toMatchObject({ helper: 'room-watcher', supporting: { calls: [] } });
    expect((await a.api<JobTokenView>('GET', `/api/jobs/${turn.id}/tokens`)).body.calls?.helper).toBe('conductor:night');

    const plain = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week')).body;
    expect(plain.total.input).toBe(repo.total.input);
    expect(plain.supportingCalls).toBeUndefined();
    const fin = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&by=class')).body;
    expect(fin.rows.map((r) => r.key).sort()).toEqual(['job', 'supporting']);
    expect(sum(fin.rows)).toBe(fin.total.input);
    expect(fin.total.tokens).toBe(plain.total.tokens + fin.supportingCalls!.tokens);
    expect(fin.supportingCalls).toMatchObject({ unknownCalls: 1 });
    const finCallers = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&by=caller')).body;
    expect(finCallers.rows.find((r) => r.key === 'jev:intake-order')).toMatchObject({ tokens: 0, unknownCalls: 1 });
    expect((await a.api('GET', '/api/usage/financials?range=week&by=class&repo=acme/shop')).body).toMatchObject({ rows: expect.arrayContaining([expect.objectContaining({ key: 'supporting', input: 100_000 })]) });

    const event = (jobId: string, id: string): UsageEvent => ({ jobId, session: 's', id, at, readAt: at, harness: 'claude-code', source: 'log', model: OPUS, input: 1, output: 1, cacheRead: 0, cacheWrite: 0 });
    store.usageEvents.add([event(shop.id, 'e1'), event(watcher.id, 'e2')]);
    type Events = { events: (UsageEvent & { caller: string; class: string })[] };
    const events = (await a.api<Events>('GET', '/api/usage/events')).body.events;
    expect(events.map((e) => [e.id, e.caller, e.class]).sort()).toEqual([['e1', 'job', 'job'], ['e2', 'room-watcher', 'supporting']]);
    expect((await a.api<Events>('GET', '/api/usage/events?class=supporting')).body.events.map((e) => e.id)).toEqual(['e2']);
    expect((await a.api<Events>('GET', '/api/usage/events?caller=job')).body.events.map((e) => e.id)).toEqual(['e1']);
    expect((await a.api('GET', '/api/usage/events?class=other')).status).toBe(400);
  });
});
