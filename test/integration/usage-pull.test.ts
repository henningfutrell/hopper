// Usage pull (issue #3076): GET /api/usage/stats sums the usage events by time grain and the dimensions asked for — token
// counts, request stats, latency percentiles, error, retry and cache hit rates, cost —, filters by the job's project, and
// pages with a cursor; GET /api/usage/pull answers the events in the order kept after a watermark, which holds across a
// restart; the CLI's formats say what the daemon's do. Real daemon, the test executor; the events are put in place.
import { afterEach, describe, expect, it } from 'vitest';
import { usagePullCall, usageStatsCall } from '../../src/cli-operator-usage-pull.ts';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import type { UsagePullView, UsageStatsView } from '../../src/domain/usage-stats.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

async function boot(dbPath?: string): Promise<TestApp> {
  let path = dbPath;
  if (!path) { const db = tempDbPath(); cleanups.push(db.cleanup); path = db.dbPath; }
  const a = await startTestApp({ dbPath: path });
  apps.push(a);
  return a;
}

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const DAY1 = '2026-11-30', DAY2 = '2026-12-01';
const event = (jobId: string, id: string, model: string, at: string, more: Partial<UsageEvent> = {}): UsageEvent => ({
  jobId, session: 's1', id, at, readAt: at, harness: 'claude-code', source: 'log', model, input: 100, output: 10, cacheRead: 300, cacheWrite: 100, ...more,
});
const text = async (a: TestApp, path: string): Promise<{ status: number; body: string; type: string }> => {
  const res = await fetch(a.url + path);
  return { status: res.status, body: await res.text(), type: res.headers.get('content-type') ?? '' };
};

describe('usage pull', () => {
  it('sums the events by model and day for one project, with request stats and cost, and pages them', async () => {
    const a = await boot();
    const shop = await a.pull({ op: 'echo' }, { title: 'Fix the cart', repo: 'acme/shop' });
    const other = await a.pull({ op: 'echo' }, { title: 'Tidy up', repo: 'acme/other' });
    a.user().store.usageEvents.add([
      event(shop.id, 'r1', 'claude-opus-5-5', `${DAY1}T08:00:00.000Z`, { durationMs: 100, turn: 't1' }),
      event(shop.id, 'r2', 'claude-opus-5-5', `${DAY1}T09:00:00.000Z`, { durationMs: 200, turn: 't1', status: 'error', retries: 2 }),
      event(shop.id, 'r3', 'claude-opus-5-5', `${DAY1}T10:00:00.000Z`, { durationMs: 300, turn: 't2', status: 'ok' }),
      event(shop.id, 'r4', 'claude-haiku-4-5', `${DAY2}T08:00:00.000Z`),
      event(other.id, 'r5', 'claude-opus-5-5', `${DAY1}T08:00:00.000Z`, { input: 999_999 }),
    ]);

    const q = `/api/usage/stats?from=${DAY1}&to=2026-12-02&grain=day&groupBy=model&project=acme/shop`;
    const r = await a.api<UsageStatsView>('GET', q);
    expect(r.status).toBe(200);
    expect(r.body.rows.map((x) => [x.bucket, x.group.model])).toEqual([[`${DAY1}T00:00:00Z`, 'claude-opus-5-5'], [`${DAY2}T00:00:00Z`, 'claude-haiku-4-5']]);
    const opus = r.body.rows[0]!;
    expect(opus.tokens).toEqual({ input: 300, output: 30, cacheRead: 900, cacheWrite: 300, reasoning: 0, total: 1530 });
    expect(opus.requests).toEqual({ calls: 3, turns: 2, jobs: 1 });
    expect(opus.latency).toMatchObject({ timedCalls: 3, meanMs: 200, p50Ms: 200 });
    expect(opus.latency!.p95Ms).toBeCloseTo(290, 6);
    expect(opus.errors).toEqual({ errors: 1, errorRate: 1 / 3, retriedCalls: 1, retryRate: 1 / 3, retries: 2 });
    expect(opus.cache).toEqual({ cacheHitRate: 900 / 1500, cacheWriteShare: 300 / 1500 });
    // Opus 5.5: $4 in, $20 out, $0.20 cache read, a 5-minute cache write 1.25 × input; a subscription account.
    expect(opus.cost!.equivalentUsd).toBeCloseTo((300 * 4 + 30 * 20 + 900 * 0.2 + 300 * 5) / 1e6, 12);
    expect(opus.cost).toMatchObject({ billedUsd: 0, unpricedCalls: 0 });

    const page1 = await a.api<UsageStatsView>('GET', `${q}&limit=1`);
    expect(page1.body.rows).toHaveLength(1);
    expect(page1.body.next).toBe('1');
    const page2 = await a.api<UsageStatsView>('GET', `${q}&limit=1&cursor=${page1.body.next}`);
    expect(page2.body.rows.map((x) => x.group.model)).toEqual(['claude-haiku-4-5']);
    expect(page2.body.next).toBeUndefined();

    // Grouped by project, both jobs' events count; only the metrics asked for are answered.
    const byProject = await a.api<UsageStatsView>('GET', `/api/usage/stats?from=${DAY1}&to=2026-12-02&grain=month&groupBy=project,harness&metrics=requests`);
    expect(byProject.body.rows.map((x) => [x.bucket, x.group, x.requests?.calls, x.tokens])).toEqual([
      ['2026-11-01T00:00:00Z', { project: 'acme/other', harness: 'claude-code' }, 1, undefined], ['2026-11-01T00:00:00Z', { project: 'acme/shop', harness: 'claude-code' }, 3, undefined],
      ['2026-12-01T00:00:00Z', { project: 'acme/shop', harness: 'claude-code' }, 1, undefined]]);

    // The CLI prints the daemon's CSV and NDJSON.
    const csv = await text(a, `${q}&format=csv`);
    expect(csv.status).toBe(200);
    const call = usageStatsCall(['stats', '--from', DAY1, '--to', '2026-12-02', '--grain', 'day', '--group-by', 'model', '--project', 'acme/shop', '--format', 'csv']);
    expect(call.path).toBe(q.replace('groupBy=model&project=acme/shop', 'groupBy=model&project=acme%2Fshop'));
    expect(csv.type).toMatch(/^text\/csv/);
    expect(call.pick!(r.body)).toBe(csv.body);
    expect(csv.body.split('\n')[0]).toBe('bucket,model,input,output,cacheRead,cacheWrite,reasoning,total,calls,turns,jobs,timedCalls,meanMs,p50Ms,p95Ms,p99Ms,errors,errorRate,retriedCalls,retryRate,retries,cacheHitRate,cacheWriteShare,equivalentUsd,billedUsd,subscriptionUsd,unpricedCalls');

    expect((await a.api('GET', '/api/usage/stats?range=week&from=2026-11-01')).status).toBe(400);
    expect((await a.api('GET', '/api/usage/stats?range=month&grain=minute')).status).toBe(200);
    expect((await a.api('GET', '/api/usage/stats?from=2025-01-01&grain=minute')).status).toBe(400);
    expect((await a.api('GET', '/api/usage/stats?groupBy=colour')).status).toBe(400);
  });

  it('pulls the events in the order kept after a watermark, across a restart', async () => {
    const a = await boot();
    const job = await a.pull({ op: 'echo' }, { title: 'Fix the cart', repo: 'acme/shop' });
    a.user().store.usageEvents.add([event(job.id, 'r1', 'claude-opus-5-5', `${DAY2}T08:00:00.000Z`), event(job.id, 'r2', 'claude-opus-5-5', `${DAY1}T08:00:00.000Z`)]);

    const first = await a.api<UsagePullView>('GET', '/api/usage/pull?limit=1');
    expect(first.body.events.map((e) => e.id)).toEqual(['r1']);
    expect(first.body.events[0]).toMatchObject({ repository: 'acme/shop', project: 'acme/shop', jobId: job.id });
    expect(first.body.more).toBe(true);
    const second = await a.api<UsagePullView>('GET', `/api/usage/pull?after=${first.body.watermark}`);
    // Kept later, pulled later, though its call was the day before.
    expect(second.body.events.map((e) => e.id)).toEqual(['r2']);
    expect(second.body.more).toBe(false);
    const mark = second.body.watermark;
    expect((await a.api<UsagePullView>('GET', `/api/usage/pull?after=${mark}`)).body).toEqual({ events: [], watermark: mark, more: false, followSeconds: 15 });

    // NDJSON ends with the watermark; the CLI prints the same.
    const nd = await text(a, '/api/usage/pull?format=ndjson');
    const lines = nd.body.trimEnd().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.at(-1)).toEqual({ watermark: mark, more: false });
    const view = (await a.api<UsagePullView>('GET', '/api/usage/pull')).body;
    expect(usagePullCall(['pull', '--format', 'ndjson']).pick!(view)).toBe(nd.body);

    // A restart keeps the watermark: only events kept after it come.
    const dbPath = a.dbPath;
    await apps.splice(apps.indexOf(a), 1)[0]!.stop();
    const b = await boot(dbPath);
    b.user().store.usageEvents.add([event(job.id, 'r3', 'claude-opus-5-5', `${DAY2}T09:00:00.000Z`)]);
    const after = await b.api<UsagePullView>('GET', `/api/usage/pull?after=${mark}`);
    expect(after.body.events.map((e) => e.id)).toEqual(['r3']);
    expect(Number(after.body.watermark)).toBeGreaterThan(Number(mark));
    // Filters apply to the pull too.
    expect((await b.api<UsagePullView>('GET', '/api/usage/pull?repository=acme/other')).body.events).toEqual([]);
  });
});
