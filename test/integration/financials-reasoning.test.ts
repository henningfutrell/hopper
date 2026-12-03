// The financials' reasoning share (issue #3022 part 7): GET /api/usage/financials `reasoning` holds, per model, the
// reasoning tokens over the output tokens of the range's usage events against the period before's, flags a sharp rise by
// the thresholds an admin sets (POST /ui/api/financials-settings `reasoningShift`), and keeps to the query's filters.
// Real daemon and database.
import { afterEach, describe, expect, it } from 'vitest';
import type { FinancialsView } from '../../src/domain/financials.ts';
import type { FinancialsSettings } from '../../src/domain/financials-settings.ts';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const event = (jobId: string, id: string, model: string, at: string, output: number, reasoning: number): UsageEvent => ({
  jobId, session: 's1', id, at, readAt: at, harness: 'codex', source: 'print', model, input: 100, output, cacheRead: 0, cacheWrite: 0, reasoning,
});

describe('the financials reasoning share (issue #3022 part 7)', () => {
  it('holds each model\'s reasoning share against the period before, flags a sharp rise, and keeps to the filters', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const a = await startTestApp({ dbPath: db.dbPath });
    apps.push(a);
    const token = await a.login();
    const now = new Date(), day = 86_400_000;
    const today = new Date(now.getTime() - 60_000).toISOString(), lastWeek = new Date(now.getTime() - 9 * day).toISOString();
    const shed = await a.pull({ op: 'echo' }, { title: 'Paint the shed', repo: 'octo/shed' });
    const barn = await a.pull({ op: 'echo' }, { title: 'Fix the barn', repo: 'octo/barn' });
    a.user().store.usageEvents.add([
      event(shed.id, 'r1', 'gpt-5', today, 200_000, 100_000),
      event(shed.id, 'r2', 'gpt-5', lastWeek, 200_000, 20_000),
      event(barn.id, 'r3', 'claude-opus-5-5', today, 150_000, 0),
    ]);

    const r = await a.api<FinancialsView>('GET', '/api/usage/financials?range=week');
    expect(r.status).toBe(200);
    const v = r.body.reasoning;
    expect(v.metered).toBe(true);
    expect(v.thresholds).toEqual({ riseFactor: 2, minShare: 0.1, minTokens: 100_000 });
    expect(v.rows.map((x) => [x.model, x.share, x.previousShare])).toEqual([['gpt-5', 0.5, 0.1], ['claude-opus-5-5', 0, undefined]]);
    expect(v.rows[0]).toMatchObject({ calls: 1, output: 200_000, reasoning: 100_000, previousCalls: 1, previousOutput: 200_000, previousReasoning: 20_000 });
    expect(v.shifts.map((s) => s.model)).toEqual(['gpt-5']);

    // The repository and model filters keep only the events of their jobs and model.
    const barnOnly = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&repo=octo/barn')).body.reasoning;
    expect(barnOnly.rows.map((x) => x.model)).toEqual(['claude-opus-5-5']);
    const none = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&repo=other/repo')).body.reasoning;
    expect(none).toMatchObject({ metered: false, rows: [], shifts: [] });
    expect((await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&model=gpt-5')).body.reasoning.rows.map((x) => x.model)).toEqual(['gpt-5']);

    // An admin raises the rise factor: the rise is no longer a shift.
    const set = await a.ui<FinancialsSettings>('/ui/api/financials-settings', { reasoningShift: { riseFactor: 10 } }, { token });
    expect(set.status).toBe(200);
    expect(set.body.reasoningShift).toEqual({ riseFactor: 10, minShare: 0.1, minTokens: 100_000 });
    expect((await a.events('types=financials.settings_changed'))[0]!.data).toMatchObject({ to: { reasoningShift: { riseFactor: 10 } } });
    expect((await a.api<FinancialsView>('GET', '/api/usage/financials?range=week')).body.reasoning.shifts).toEqual([]);
    expect((await a.ui('/ui/api/financials-settings', { reasoningShift: { riseFactor: 0.5 } }, { token })).status).toBe(400);
  });
});
