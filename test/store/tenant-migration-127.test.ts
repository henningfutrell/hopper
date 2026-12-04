// Tenant migration 127 (issue #3164 part 13): the ledger gets its `follows` column and is rebuilt, so the item of a job whose
// join ended finished before this build follows the item of the job it joined, in place of blocked for want of a pull request.
import { describe, expect, it } from 'vitest';
import { migrateTenant } from '../../src/store/tenant-migrations.ts';
import { useTempStore } from './helpers.ts';

const t = useTempStore();
const K = 'https://github.com/o/r/issues/7';
const J = 'signed-webhook:alerts:a-1';
const PR = 'https://github.com/o/r/pull/9';

describe('tenant migration 127: a joined item follows the item it joined', () => {
  it('rebuilds the ledger so a joined item is in PR open on the pull request of the item it joined', () => {
    const raw = t.tenantAt(t.url(), 126);
    const job = (id: string, key: string, kind: string, sourceState?: unknown) => raw.run('INSERT INTO jobs (id, status, created_at, source_key, body) VALUES (?, ?, ?, ?, ?)',
      id, 'finished', '2026-12-04T10:00:00.000Z', key, JSON.stringify({ id, source: { source: kind, kind, key }, ...(sourceState ? { sourceState } : {}) }));
    job('k1', K, 'github', { source: { follow: 'open', pullRequest: PR } });
    job('j1', J, 'signed-webhook');
    let n = 0;
    const event = (type: string, jobId: string, data: Record<string, unknown> = {}) =>
      raw.run('INSERT INTO events (id, type, at, job_id, data) VALUES (?, ?, ?, ?, ?)', `e${n++}`, type, '2026-12-04T10:00:00.000Z', jobId, JSON.stringify(data));
    event('job.queued', 'k1'); event('job.finished', 'k1', { result: 'pull request ready for review' });
    event('job.queued', 'j1'); event('job.room_joined', 'j1', { by: 'admin', into: 'k1' });
    event('job.room_join_ended', 'j1', { into: 'k1', status: 'finished', outcome: 'finished' });
    event('job.finished', 'j1', { result: 'done with job k1, which it was joined into' });
    migrateTenant(raw);
    expect(raw.all('SELECT key, state, pull_request, follows FROM work_items ORDER BY key')).toEqual([
      { key: K, state: 'pr_open', pull_request: PR, follows: null },
      { key: J, state: 'pr_open', pull_request: PR, follows: K },
    ]);
    raw.close();
  });
});
