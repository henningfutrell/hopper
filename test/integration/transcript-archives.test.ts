// Issue #3320: a job's transcript archive through the real daemon. When the job ends, the engine writes its archive — its
// agent session and the supporting calls made for it —; the checkpoint's removal leaves it; a person downloads the zip,
// reads its manifest, and reads one entry as turns. Access decides as for the job's terminal. OpenFGA is the double at its port.
//
// The run of the job's agent is a `job` agent-call record (issue #3319 part 3), which the archive leaves out: it holds the session.
//
// Feature: the transcript archive
//   Scenario: a job's end writes its archive, which outlives its checkpoint and is read as turns
//   Scenario: no archive, no entry, a day with none, and a read Access denies
import { gzipSync } from 'node:zlib';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import type { TranscriptArchiveEntryPage, TranscriptArchiveView } from '../../src/domain/transcript-archives.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { createFakeAuthorizationServer, type FakeAuthorizationServer } from '../support/fake-authorization-server.ts';
import { createManualSource } from '../support/manual-source.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
let cleanup: (() => void) | undefined;

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  cleanup?.();
  cleanup = undefined;
});

async function boot(fga = createFakeAuthorizationServer()): Promise<{ a: TestApp; fga: FakeAuthorizationServer }> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  const a = await startTestApp({ dbPath: db.dbPath, source: createManualSource(), plugins: { machines: lanes(1) }, seams: { levels: [], authorizationServer: fga } });
  apps.push(a);
  return { a, fga };
}

const AT = '2026-10-14T12:00:00.000Z';
const session = [
  JSON.stringify({ type: 'user', timestamp: AT, message: { role: 'user', content: 'Fix the parser' } }),
  JSON.stringify({ type: 'assistant', timestamp: AT, message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed it.' }] } }),
].join('\n');
const tldr = { class: 'supporting' as const, caller: { subsystem: 'tldr', actor: { kind: 'hopper' as const } }, callee: { requestedModel: 'haiku' }, prompt: 'Sum up the card.' };

const zipOf = async (a: TestApp, path: string, token: string): Promise<{ status: number; type: string | null; body: Buffer }> => {
  const res = await fetch(new URL(path, a.url), { headers: { 'x-hopper-session': token } });
  return { status: res.status, type: res.headers.get('content-type'), body: Buffer.from(await res.arrayBuffer()) };
};

describe('the transcript archive', () => {
  it('is written when the job ends, outlives its checkpoint, and is read as turns', async () => {
    const { a } = await boot();
    const token = await a.login();
    const job = await a.pull({ op: 'sleep', ms: 60_000 });
    const { store, agentCalls } = a.user();
    store.checkpoints.put({ jobId: job.id, at: AT, patch: gzipSync(''), session: gzipSync(session) });
    await agentCalls.record({ ...tldr, scope: { jobId: job.id } }, async () => ({ value: 1, text: 'Fix the parser bug.' }));
    expect((await a.ui(`/ui/api/jobs/${job.id}/cancel`, {}, { token })).status).toBe(200);
    await waitFor(() => store.transcriptArchives.get(`job:${job.id}`)?.ended, { what: 'the archive written at the job\'s end' });
    // Issue #3319 part 3: the run of its agent is one `job` agent-call record, cancelled with the job; the archive leaves it out.
    const run = await waitFor(() => store.agentCalls.list({ jobId: job.id, subsystem: 'job' }).find((r) => r.outcome !== 'started'), { what: 'the run\'s record completed' });
    expect(run).toMatchObject({ class: 'job', outcome: 'cancelled', caller: { subsystem: 'job', actor: { kind: 'agent', id: job.id } }, scope: { jobId: job.id } });
    expect(store.agentCalls.list({ jobId: job.id, subsystem: 'job' })).toHaveLength(1);

    store.checkpoints.remove(job.id);
    const zip = await zipOf(a, `/api/jobs/${job.id}/transcript-archive`, token);
    expect(zip.status).toBe(200);
    expect(zip.type).toContain('application/zip');
    const files = unzipSync(zip.body);
    expect(strFromU8(files['job/session.jsonl']!)).toContain('Fix the parser');

    const view = await a.ui<TranscriptArchiveView>(`/ui/api/jobs/${job.id}/transcript-archive`, {}, { token });
    expect(view.status).toBe(200);
    expect(view.body.entries.map((e) => [e.kind, e.class, e.caller.subsystem])).toEqual([['session', 'job', 'job'], ['call', 'supporting', 'tldr']]);
    for (const e of view.body.entries) {
      const page = await a.ui<TranscriptArchiveEntryPage>(`/ui/api/jobs/${job.id}/transcript-archive`, { path: e.path }, { token });
      expect(page.status).toBe(200);
      expect(page.body.entry).toEqual(e);
      expect(page.body.turns[0]!.parts.length).toBeGreaterThan(0);
    }
  });

  it('refuses a job with no archive, an entry it does not hold, a day with none, and a read Access denies', async () => {
    const { a, fga } = await boot();
    const token = await a.login();
    const job = await a.pull({ op: 'sleep', ms: 60_000 });
    expect((await zipOf(a, `/api/jobs/${job.id}/transcript-archive`, token)).status).toBe(404);
    expect((await a.ui(`/ui/api/jobs/${job.id}/transcript-archive`, {}, { token })).status).toBe(404);
    expect((await zipOf(a, '/api/jobs/nope/transcript-archive', token)).status).toBe(404);
    expect((await zipOf(a, '/api/transcript-archives/daily/2026-12-08', token)).status).toBe(404);
    expect((await zipOf(a, '/api/transcript-archives/daily/yesterday', token)).status).toBe(400);

    a.user().store.checkpoints.put({ jobId: job.id, at: AT, patch: gzipSync(''), session: gzipSync(session) });
    expect((await a.ui(`/ui/api/jobs/${job.id}/cancel`, {}, { token })).status).toBe(200);
    await waitFor(() => a.user().store.transcriptArchives.get(`job:${job.id}`)?.ended, { what: 'the archive' });
    expect((await a.ui(`/ui/api/jobs/${job.id}/transcript-archive`, { path: 'calls/none.json' }, { token })).status).toBe(404);
    fga.reachable = false;
    const denied = await zipOf(a, `/api/jobs/${job.id}/transcript-archive`, token);
    expect(denied.status).toBe(403);
    expect(denied.body.toString('utf8')).not.toContain('Fixed it');
  });
});
