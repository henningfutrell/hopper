// The issue state the ledger holds (issue #3569): an issue read of the issue graph that is older than the newest issue
// state the ledger holds is old news, at a rebuild too. A rebuild replays every event and then applies each stored graph
// read; a graph read made while the issue was open, before a later close, reopened the issue in the ledger, and the
// ledger-vs-GitHub watcher reported `issue_state` drift for done and partly done items after each update that rebuilt it.
// Migration 141 rebuilds the ledger with the rule, so the rows the build before kept stale are corrected at the update.
import { describe, expect, it } from 'vitest';
import type { JobSourceRef } from '../../src/domain/types.ts';
import { migrateTenant, TENANT_SCHEMA_VERSION } from '../../src/store/tenant-migrations.ts';
import { RECENT_TENANT_MIGRATIONS } from '../../src/store/tenant-migrations-recent.ts';
import { ledgerIssueStateOrder } from '../../src/store/work-items.ts';
import { spec, useTempStore } from './helpers.ts';

const t = useTempStore();
const KEY = 'https://github.com/o/r/issues/1';
const PR = 'https://github.com/o/r/pull/3';
const ref = (key: string, number: number): JobSourceRef => ({ source: 'github', kind: 'github', key, repo: 'o/r', number });
const at = (m: number) => new Date(Date.parse('2026-12-30T10:00:00.000Z') + m * 60_000).toISOString();
const openNode = { nodes: [{ id: KEY, kind: 'issue' as const, attrs: { state: 'OPEN' } }], edges: [] };

describe('the issue state the ledger holds', () => {
  for (const [state, finished, merged] of [
    ['done', { result: 'pull request ready for review' }, { pullRequest: PR, part: false }],
    ['partly_done', { result: 'partly done', partlyDone: PR }, { pullRequest: PR, part: true }],
  ] as const) {
    it(`a ${state} item whose issue closed after a graph read stays closed at a rebuild`, () => {
      const store = t.open(t.url());
      const a = store.jobs.create(spec, 50, ref(KEY, 1));
      store.events.append({ type: 'job.queued', jobId: a.id, data: { spec, priority: 50 }, at: at(0) });
      store.events.append({ type: 'job.finished', jobId: a.id, data: finished, at: at(1) });
      store.events.append({ type: 'job.pull_request_merged', jobId: a.id, data: merged, at: at(2) });
      // The issue graph reads the issue while it is still open, after the item got to its state.
      store.issueGraph.record(KEY, openNode, at(3));
      expect(store.workItems.get(KEY)).toMatchObject({ state, issueState: 'open' });
      // The issue closes later: a delivery, or the fallback read.
      store.events.append({ type: 'work_item.issue_closed', data: { key: KEY, reason: 'completed', via: 'read' }, at: at(10) });
      expect(store.workItems.get(KEY)).toMatchObject({ state: 'done', issueState: 'closed', issueReason: 'completed' });
      // The rebuild holds the same rows; it skips the graph read the close made old news, so the version counts one move less.
      const rows = () => store.workItems.list().map(({ version: _v, ...rest }) => rest);
      const live = rows();
      store.workItems.rebuild();
      expect(rows()).toEqual(live);
      // A graph read older than the close is old news; a newer one that says open is a reopen.
      store.issueGraph.record(KEY, openNode, at(5));
      expect(store.workItems.get(KEY)).toMatchObject({ state: 'done', issueState: 'closed' });
      store.issueGraph.record(KEY, openNode, at(20));
      expect(store.workItems.get(KEY)).toMatchObject({ issueState: 'open' });
      store.workItems.rebuild();
      expect(store.workItems.get(KEY)).toMatchObject({ issueState: 'open' });
      store.close();
    });
  }

  it('a new job of the item forgets the issue state and its time: a graph read after it counts again', () => {
    const store = t.open(t.url());
    const a = store.jobs.create(spec, 50, ref(KEY, 1));
    store.events.append({ type: 'job.queued', jobId: a.id, data: { spec, priority: 50 }, at: at(0) });
    store.events.append({ type: 'job.finished', jobId: a.id, data: { result: 'done by hand' }, at: at(1) });
    store.events.append({ type: 'work_item.issue_closed', data: { key: KEY, reason: 'completed', via: 'read' }, at: at(10) });
    expect(store.workItems.get(KEY)).toMatchObject({ issueState: 'closed', issueAt: at(10) });
    const b = store.jobs.create(spec, 50, ref(KEY, 1));
    store.events.append({ type: 'job.queued', jobId: b.id, data: { spec, priority: 50 }, at: at(11) });
    expect(store.workItems.get(KEY)?.issueAt).toBeUndefined();
    store.close();
  });

  it('migration 141 corrects the done and partly done rows the build before kept with their issue open', () => {
    const url = t.url();
    const db = t.tenantAt(url, TENANT_SCHEMA_VERSION - (RECENT_TENANT_MIGRATIONS.length - RECENT_TENANT_MIGRATIONS.indexOf(ledgerIssueStateOrder)));
    const KEY2 = 'https://github.com/o/r/issues/2';
    const PR2 = 'https://github.com/o/r/pull/4';
    db.run('INSERT INTO jobs (id, status, created_at, source_key, body) VALUES (?, ?, ?, ?, ?)', 'j1', 'done', at(0), KEY, JSON.stringify({ id: 'j1', source: ref(KEY, 1) }));
    db.run('INSERT INTO jobs (id, status, created_at, source_key, body) VALUES (?, ?, ?, ?, ?)', 'j2', 'done', at(0), KEY2, JSON.stringify({ id: 'j2', source: ref(KEY2, 2) }));
    const events: [string, string | null, Record<string, unknown>][] = [
      ['job.queued', 'j1', {}],
      ['job.finished', 'j1', { result: 'pull request ready for review' }],
      ['job.pull_request_merged', 'j1', { pullRequest: PR, part: false }],
      ['job.queued', 'j2', {}],
      ['job.finished', 'j2', { result: 'partly done', partlyDone: PR2 }],
      ['job.pull_request_merged', 'j2', { pullRequest: PR2, part: true }],
      ['work_item.issue_closed', null, { key: KEY, reason: 'completed', via: 'read' }],
      ['work_item.issue_closed', null, { key: KEY2, reason: 'completed', via: 'delivery' }],
    ];
    events.forEach(([type, job, data], n) => db.run('INSERT INTO events (id, type, at, job_id, data) VALUES (?, ?, ?, ?, ?)', `e${n}`, type, at(n), job, JSON.stringify(data)));
    // The graph read each issue while it was open, after the merges and before the closes.
    for (const key of [KEY, KEY2]) db.run('INSERT INTO graph_nodes (id, kind, attrs, read_at) VALUES (?, ?, ?, ?)', key, 'issue', JSON.stringify({ state: 'OPEN' }), at(5.5));
    // The rows as the build before kept them: issue open.
    db.run('INSERT INTO work_items (key, state, state_since, job_id, pull_request, version, body) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING', KEY, 'done', at(2), 'j1', PR, 9, JSON.stringify({ key: KEY, state: 'done', issueState: 'open' }));
    db.run('INSERT INTO work_items (key, state, state_since, job_id, pull_request, version, body) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING', KEY2, 'partly_done', at(5), 'j2', PR2, 9, JSON.stringify({ key: KEY2, state: 'partly_done', issueState: 'open' }));
    migrateTenant(db);
    const rows = db.all("SELECT key, state, body::jsonb->>'issueState' AS issue FROM work_items ORDER BY key");
    expect(rows).toEqual([{ key: KEY, state: 'done', issue: 'closed' }, { key: KEY2, state: 'done', issue: 'closed' }]);
    // No job was queued again: the migration touched no job and appended no event.
    expect(db.all('SELECT id, status FROM jobs ORDER BY id')).toEqual([{ id: 'j1', status: 'done' }, { id: 'j2', status: 'done' }]);
    expect(Number(db.get('SELECT count(*) AS n FROM events')?.n)).toBe(events.length);
    db.close();
  });
});
