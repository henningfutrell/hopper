// Issue #3175 part 7, through the real daemon and its HTTP server: the settings of the wake-on-change monitors, kept in the
// database and set through the UI session, the defaults when never set, read back with what applies to a repository and a
// job source.
//
// Feature: the monitors are configurable, with sensible defaults
//   Scenario: a fresh hopper answers every kind on, a day, then overdue
//   Scenario: an admin sets a source, an org and a repository; the next read applies them, recorded once, with no restart
//   Scenario: a kind the hopper does not know, a value out of range, or a bad repository is refused
import { afterEach, describe, expect, it } from 'vitest';
import type { EffectiveMonitors, MonitorSettings } from '../../src/domain/monitor-settings.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  return a;
}

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

type View = { settings: MonitorSettings; effective: EffectiveMonitors };
const read = async (a: TestApp, query = '') => (await a.api<View>('GET', `/api/monitor-settings${query}`)).body;
const EMPTY = { all: {}, orgs: {}, repos: {}, sources: {} };

describe('the monitor settings (issue #3175 part 7)', () => {
  it('are the defaults on a fresh hopper', async () => {
    const a = await boot();
    const v = await read(a, '?repo=octo/tools&source=github');
    expect(v.settings).toEqual(EMPTY);
    for (const k of Object.values(v.effective.kinds)) expect(k).toEqual({ on: true, from: 'default' });
    expect(v.effective.deadlineMs).toEqual({ ms: 24 * 3600_000, from: 'default' });
    expect(v.effective.atBound).toEqual({ action: 'overdue', from: 'default' });
  });

  it('are set for a source, an org and a repository, and apply at the next read', async () => {
    const a = await boot();
    const token = await a.login();
    const set = await a.ui<View>('/ui/api/monitor-settings', {
      sources: { github: { everyMinutes: 10 } }, orgs: { Octo: { kinds: { deployment: false } } }, repos: { 'Octo/Tools': { atBound: 'end', deadlineHours: 6 } },
    }, { token });
    expect(set.status).toBe(200);
    expect(set.body.settings).toEqual({ all: {}, orgs: { octo: { kinds: { deployment: false } } }, repos: { 'octo/tools': { atBound: 'end', deadlineHours: 6 } }, sources: { github: { everyMinutes: 10 } } });
    const there = (await read(a, '?repo=octo/tools&source=github')).effective;
    expect(there.kinds.deployment).toEqual({ on: false, from: 'org' });
    expect(there.atBound).toEqual({ action: 'end', from: 'repo' });
    expect(there.deadlineMs).toEqual({ ms: 6 * 3600_000, from: 'repo' });
    expect(there.maxEveryMs).toEqual({ ms: 600_000, from: 'source' });
    expect((await read(a, '?repo=other/site')).effective.kinds.deployment).toEqual({ on: true, from: 'default' });
    const changes = await a.events('types=monitor_settings.changed');
    expect(changes.map((e) => e.data)).toEqual([expect.objectContaining({ orgs: 1, repos: 1, sources: 1, off: ['deployment'] })]);
  });

  it('set the changes that wake each kind for a scope, and refuse a change it does not know (part 8)', async () => {
    const a = await boot();
    const token = await a.login();
    const set = await a.ui<View>('/ui/api/monitor-settings', { all: { changes: { pull_request: ['ready', 'review'] } }, repos: { 'octo/tools': { changes: { issue: [] } } } }, { token });
    expect(set.status).toBe(200);
    expect(set.body.settings.all).toEqual({ changes: { pull_request: ['review', 'ready'] } });
    const there = (await read(a, '?repo=octo/tools')).effective;
    expect(there.changes.pull_request).toEqual({ wakeOn: ['review', 'ready'], from: 'all' });
    expect(there.changes.issue).toEqual({ wakeOn: [], from: 'repo' });
    expect((await a.events('types=monitor_settings.changed')).map((e) => e.data)).toEqual([expect.objectContaining({ narrowed: ['pull_request', 'issue'] })]);
    expect((await a.ui('/ui/api/monitor-settings', { all: { changes: { pull_request: ['tweet'] } } }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/monitor-settings', { all: { changes: { signal: ['received'] } } }, { token })).status).toBe(400);
  });

  it('set whether a change that wakes a job is kept as a Signal, off when never set (part 9)', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await read(a)).effective.signals).toEqual({ on: false, from: 'default' });
    const set = await a.ui<View>('/ui/api/monitor-settings', { all: { signals: true }, repos: { 'octo/tools': { signals: false } } }, { token });
    expect(set.status).toBe(200);
    expect(set.body.effective.signals).toEqual({ on: true, from: 'all' });
    expect((await read(a, '?repo=octo/tools')).effective.signals).toEqual({ on: false, from: 'repo' });
    expect((await a.ui('/ui/api/monitor-settings', { all: { signals: 'yes' } }, { token })).status).toBe(400);
  });

  it('refuses a kind it does not know, a value out of range, and a repository that is not owner/name', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/monitor-settings', { all: { kinds: { alarm: false } } }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/monitor-settings', { all: { everyMinutes: 0 } }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/monitor-settings', { all: { atBound: 'sleep' } }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/monitor-settings', { repos: { tools: { deadlineHours: 2 } } }, { token })).status).toBe(400);
    expect((await read(a)).settings).toEqual(EMPTY);
  });
});
