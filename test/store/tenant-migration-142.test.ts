// Tenant migration 142 (issue #3580): helper runs are no work items. The jobs get their generated `helper_run` column, which
// the jobs read filters on, and the ledger is rebuilt with no item of a helper run; their jobs and events stay. After it, a
// helper run's events move no item.
import { describe, expect, it } from 'vitest';
import type { JobSourceRef } from '../../src/domain/types.ts';
import { migrateTenant } from '../../src/store/tenant-migrations.ts';
import { spec, useTempStore } from './helpers.ts';

const t = useTempStore();
const K = 'https://github.com/o/r/issues/7';
const RUN = 'direct:room-watcher-1';

describe('tenant migration 142: helper runs are no work items', () => {
  it('rebuilds the ledger with no item of a helper run, and keeps its job and its events', () => {
    const raw = t.tenantAt(t.url(), 141);
    const job = (id: string, key: string, labels: string[]) => raw.run('INSERT INTO jobs (id, status, created_at, source_key, body) VALUES (?, ?, ?, ?, ?)',
      id, 'finished', '2026-12-04T10:00:00.000Z', key, JSON.stringify({ id, source: { source: 'direct', kind: 'direct', key, labels } }));
    job('k1', K, ['hopper']);
    job('w1', RUN, ['direct:query', 'hopper:room-watcher']);
    job('c1', 'direct:conductor-1', ['direct:query', 'hopper:conductor']);
    let n = 0;
    const event = (type: string, jobId: string, data: Record<string, unknown> = {}) =>
      raw.run('INSERT INTO events (id, type, at, job_id, data) VALUES (?, ?, ?, ?, ?)', `e${n++}`, type, '2026-12-04T10:00:00.000Z', jobId, JSON.stringify(data));
    for (const id of ['k1', 'w1', 'c1']) { event('job.queued', id); event('job.finished', id, { result: 'done' }); }
    // The rows the build before kept.
    raw.run('INSERT INTO work_items (key, state, state_since, job_id, version, body) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING', RUN, 'done', '2026-12-04T10:00:00.000Z', 'w1', 2, JSON.stringify({ key: RUN, state: 'done' }));
    migrateTenant(raw);
    expect(raw.all('SELECT key FROM work_items ORDER BY key')).toEqual([{ key: K }]);
    expect(raw.all('SELECT id, helper_run FROM jobs ORDER BY id')).toEqual([{ id: 'c1', helper_run: true }, { id: 'k1', helper_run: false }, { id: 'w1', helper_run: true }]);
    expect(raw.all('SELECT count(*)::int AS n FROM events')).toEqual([{ n: 6 }]);
    raw.close();
  });

  it('moves no item on a helper run\'s events, and the jobs read leaves its job out when asked', () => {
    const store = t.open(t.url());
    const ref = (key: string, labels: string[]): JobSourceRef => ({ source: 'direct', kind: 'direct', key, labels });
    const work = store.jobs.create(spec, 50, ref(K, ['hopper']));
    const run = store.jobs.create(spec, 90, ref(RUN, ['direct:query', 'hopper:room-watcher']));
    for (const j of [work, run]) {
      store.events.append({ type: 'job.queued', jobId: j.id, data: { spec, priority: j.priority } });
      store.events.append({ type: 'job.finished', jobId: j.id, data: { result: 'done' } });
    }
    expect(store.workItems.get(RUN)).toBeUndefined();
    expect(store.workItems.get(K)).toBeDefined();
    store.workItems.rebuild();
    expect(store.workItems.list().map((i) => i.key)).toEqual([K]);
    expect(store.jobs.list({ helperRuns: false }).map((j) => j.id)).toEqual([work.id]);
    expect(store.jobs.list().map((j) => j.id).sort()).toEqual([work.id, run.id].sort());
    store.close();
  });
});
