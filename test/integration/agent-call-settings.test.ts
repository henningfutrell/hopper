// The agent-call record settings (issue #3317) through the real daemon: read with their defaults, saved by an admin and read
// back (the transcript archives' retention too, issue #3320, and the audit read log's, issue #3323), recorded as `agent_calls.settings_changed`; a shorter retention removes the older records at once; off, the user's
// recorder records no call; a bad value is refused.
import { afterEach, describe, expect, it } from 'vitest';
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

type Settings = { on: boolean; retentionDays: number; maxRecordBytes: number; archiveRetentionDays: number; readLogRetentionDays: number; pruned?: number; prunedArchives?: number; prunedReads?: number };
const ask = { class: 'supporting' as const, caller: { subsystem: 'questions', actor: { kind: 'hopper' as const } }, callee: { requestedModel: 'sonnet' }, prompt: 'Which branch?' };

describe('the agent-call record settings', () => {
  it('are read, saved by an admin, kept, applied to the next call and recorded', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.api<Settings>('GET', '/api/agent-call-settings')).body).toEqual({ on: true, retentionDays: 30, maxRecordBytes: 1048576, archiveRetentionDays: 365, readLogRetentionDays: 365 });

    const { store, agentCalls } = a.user();
    expect(await agentCalls.record(ask, async () => ({ value: 'main', text: 'Use main.' }))).toBe('main');
    expect(store.agentCalls.list().map((r) => r.outcome)).toEqual(['answered']);

    const saved = await a.ui<Settings>('/ui/api/agent-call-settings', { retentionDays: 7, maxRecordBytes: 65536, archiveRetentionDays: 90, readLogRetentionDays: 30 }, { token });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ on: true, retentionDays: 7, maxRecordBytes: 65536, archiveRetentionDays: 90, readLogRetentionDays: 30, pruned: 0, prunedArchives: 0, prunedReads: 0 });
    expect((await a.api<Settings>('GET', '/api/agent-call-settings')).body).toEqual({ on: true, retentionDays: 7, maxRecordBytes: 65536, archiveRetentionDays: 90, readLogRetentionDays: 30 });
    expect(store.events.recent(10, ['agent_calls.settings_changed']).map((e) => e.data)).toEqual([
      { from: { on: true, retentionDays: 30, maxRecordBytes: 1048576, archiveRetentionDays: 365, readLogRetentionDays: 365 }, to: { on: true, retentionDays: 7, maxRecordBytes: 65536, archiveRetentionDays: 90, readLogRetentionDays: 30 }, by: expect.any(String) },
    ]);

    expect((await a.ui<Settings>('/ui/api/agent-call-settings', { on: false }, { token })).body).toMatchObject({ on: false });
    expect(await agentCalls.record(ask, async () => ({ value: 'quiet' }))).toBe('quiet');
    expect(store.agentCalls.list()).toHaveLength(1);

    for (const bad of [{}, { retentionDays: 0 }, { maxRecordBytes: 1 }, { archiveRetentionDays: 0 }, { readLogRetentionDays: 0 }, { on: 'yes' }, { other: 1 }]) {
      expect((await a.ui('/ui/api/agent-call-settings', bad, { token })).status).toBe(400);
    }
  });
});
