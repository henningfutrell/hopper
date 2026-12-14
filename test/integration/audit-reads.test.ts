// Issue #3323: the audit read log through the real daemon and the real store. Each read of the agent-call audit — one record
// through the UI session, an API token or the CLI, a list with its filters —, of a job's transcript and of its transcript
// archive (manifest, entry, download) adds one entry and one `audit.read` event naming the reader and the way. A read of the
// read log adds one entry and no more: the entry is not in its own answer, and reading again adds only one more. The read log
// has no route that changes or removes an entry; only its retention sweep removes one. OpenFGA is the double at its port.
//
// Feature: the audit read log
//   Scenario: each way of reading is recorded once, with the reader and the way
//   Scenario: a read of the read log is one entry, and no loop
//   Scenario: append-only, but for the retention sweep
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from '../../src/cli.ts';
import type { AgentCallAuditPage } from '../../src/domain/agent-call-audit.ts';
import type { AuditRead, AuditReadPage } from '../../src/domain/audit-reads.ts';
import { databaseUrlFor } from '../support/database.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { createFakeAuthorizationServer } from '../support/fake-authorization-server.ts';
import { rawRequest } from '../support/http.ts';
import { createManualSource } from '../support/manual-source.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
let cleanup: (() => void) | undefined;

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  cleanup?.();
  cleanup = undefined;
});

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  const a = await startTestApp({ dbPath: db.dbPath, source: createManualSource(), plugins: { machines: lanes(1) }, seams: { levels: [], authorizationServer: createFakeAuthorizationServer() } });
  apps.push(a);
  return a;
}

const AT = '2026-10-14T12:00:00.000Z';
const session = [
  JSON.stringify({ type: 'user', timestamp: AT, message: { role: 'user', content: 'Fix the parser' } }),
  JSON.stringify({ type: 'assistant', timestamp: AT, message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed it.' }] } }),
].join('\n');
const tldr = { class: 'supporting' as const, caller: { subsystem: 'tldr', actor: { kind: 'hopper' as const } }, callee: { requestedModel: 'haiku' }, prompt: 'Sum up the card.' };

const get = async (a: TestApp, path: string, token: string): Promise<{ status: number; body: unknown }> => {
  const res = await fetch(new URL(path, a.url), { headers: { 'x-hopper-session': token } });
  const text = await res.text();
  return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
};

async function hopper(a: TestApp, argv: string[]): Promise<{ code: number; out: string }> {
  const out: string[] = [];
  const io: CliIo = { env: { HOPPER_DATABASE_URL: databaseUrlFor(a.dbPath) }, stdin: () => '', out: (x) => out.push(x), err: () => {} };
  const code = await runCli([...argv, '--url', a.url], io);
  return { code, out: out.join('') };
}

/** The entries, oldest first, straight from the store (a read through the store is no read of the audit). */
const entries = (a: TestApp): AuditRead[] => a.user().store.auditReads.list({ limit: 500 }).reverse();
const auditEvents = (a: TestApp) => a.user().store.events.recent(500, ['audit.read']);

describe('the audit read log (issue #3323)', () => {
  it('records each way of reading once, with the reader and the way', async () => {
    const a = await boot();
    const token = await a.login();
    const job = await a.pull({ op: 'sleep', ms: 60_000 });
    const { store, agentCalls } = a.user();
    store.checkpoints.put({ jobId: job.id, at: AT, patch: gzipSync(''), session: gzipSync(session) });
    await agentCalls.record({ ...tldr, scope: { jobId: job.id } }, async () => ({ value: 1, text: 'Fix the parser bug.' }));
    const callId = store.agentCalls.list({ subsystem: 'tldr' })[0]!.id;
    expect(entries(a)).toEqual([]);

    // One record, through the UI session.
    expect((await get(a, `/api/agent-calls/${callId}`, token)).status).toBe(200);
    expect(entries(a)).toMatchObject([{ kind: 'call', record: callId, jobId: job.id, reader: { via: 'ui' } }]);

    // A list with its filters: one entry, its filters and how many it answered.
    const listed = await get(a, '/api/agent-calls?caller=tldr&q=parser&limit=5', token);
    expect((listed.body as AgentCallAuditPage).calls).toHaveLength(1);
    expect(entries(a)[1]).toMatchObject({ kind: 'calls', filters: { caller: 'tldr', q: 'parser', limit: '5' }, count: 1 });

    // Through an API token: its id and its grant name it.
    const minted = await a.ui<{ token: string; grant: string }>('/ui/api/api-tokens', { action: 'mint', label: 'audit agent', scopes: ['*'] }, { token });
    expect(minted.status).toBe(200);
    const viaApi = await rawRequest(a.url, { method: 'GET', path: `/api/agent-calls/${callId}`, headers: { authorization: `Bearer ${minted.body.token}` } });
    expect(viaApi.status).toBe(200);
    expect(entries(a)[2]).toMatchObject({ kind: 'call', record: callId, reader: { via: 'api', grantId: minted.body.grant, label: 'audit agent', tokenId: expect.any(String) } });

    // Through the operator CLI.
    expect((await hopper(a, ['audit', 'show', callId])).code).toBe(0);
    expect(entries(a)[3]).toMatchObject({ kind: 'call', record: callId, reader: { via: 'cli' } });

    // The job's transcript.
    expect((await a.ui(`/ui/api/jobs/${job.id}/transcript`, {}, { token })).status).toBe(200);
    expect(entries(a)[4]).toMatchObject({ kind: 'transcript', record: job.id, jobId: job.id, reader: { via: 'ui' } });

    // The transcript archive: its manifest, an entry, and a download.
    expect((await a.ui(`/ui/api/jobs/${job.id}/cancel`, {}, { token })).status).toBe(200);
    await waitFor(() => store.transcriptArchives.get(`job:${job.id}`)?.ended, { what: 'the archive written at the job\'s end' });
    const view = await a.ui<{ entries: { path: string }[] }>(`/ui/api/jobs/${job.id}/transcript-archive`, {}, { token });
    expect(view.status).toBe(200);
    const path = view.body.entries[0]!.path;
    expect((await a.ui(`/ui/api/jobs/${job.id}/transcript-archive`, { path }, { token })).status).toBe(200);
    expect((await get(a, `/api/jobs/${job.id}/transcript-archive`, token)).status).toBe(200);
    expect(entries(a).slice(5)).toMatchObject([
      { kind: 'archive', record: job.id, jobId: job.id }, { kind: 'archive-entry', record: job.id, path }, { kind: 'archive-download', record: job.id, jobId: job.id },
    ]);

    // A read refused or of nothing is no read: nothing was served.
    expect((await get(a, '/api/agent-calls/nope', token)).status).toBe(404);
    expect(entries(a)).toHaveLength(8);

    // Each entry is an `audit.read` event too, on the job's timeline when it names one.
    const events = auditEvents(a);
    expect(events).toHaveLength(8);
    expect(events.find((e) => e.data.kind === 'archive-download')).toMatchObject({ jobId: job.id, data: { record: job.id, via: 'ui' } });
    expect(new Set(events.map((e) => e.data.readId))).toEqual(new Set(entries(a).map((r) => r.id)));
  });

  it('records a read of the read log as one entry, and no more', async () => {
    const a = await boot();
    const token = await a.login();
    await a.user().agentCalls.record(tldr, async () => ({ value: 1, text: 'Done.' }));
    expect((await get(a, '/api/agent-calls', token)).status).toBe(200);

    const first = await get(a, '/api/audit-reads', token);
    expect(first.status).toBe(200);
    // The read of the read log is not in its own answer.
    expect((first.body as AuditReadPage).reads.map((r) => r.kind)).toEqual(['calls']);
    expect(entries(a).map((r) => r.kind)).toEqual(['calls', 'reads']);
    expect(entries(a)[1]).toMatchObject({ count: 1, reader: { via: 'ui' } });

    // A second read answers the first read's entry, and adds one more: never an entry for the entries it answered.
    const second = await get(a, '/api/audit-reads?kind=reads&since=2000-01-01T00:00:00.000Z', token);
    expect((second.body as AuditReadPage).reads.map((r) => r.kind)).toEqual(['reads']);
    expect(entries(a).map((r) => r.kind)).toEqual(['calls', 'reads', 'reads']);
    expect(entries(a)[2]).toMatchObject({ filters: { kind: 'reads', since: '2000-01-01T00:00:00.000Z' }, count: 1 });
    expect(auditEvents(a)).toHaveLength(3);

    // The CLI reads the same log, and is one entry too.
    const cli = await hopper(a, ['audit', 'reads', '--kind', 'calls']);
    expect(cli.code).toBe(0);
    expect((JSON.parse(cli.out) as AuditReadPage).reads.map((r) => r.kind)).toEqual(['calls']);
    expect(entries(a).map((r) => [r.kind, r.reader.via])).toEqual([['calls', 'ui'], ['reads', 'ui'], ['reads', 'ui'], ['reads', 'cli']]);

    // Filters by reader, record and job; pages follow their cursor.
    const person = entries(a)[0]!.reader.person;
    expect(((await get(a, `/api/audit-reads?reader=${encodeURIComponent(person.toUpperCase())}&kind=calls`, token)).body as AuditReadPage).reads).toHaveLength(1);
    expect(((await get(a, '/api/audit-reads?record=nope', token)).body as AuditReadPage).reads).toEqual([]);
    const paged = (await get(a, '/api/audit-reads?limit=2', token)).body as AuditReadPage;
    expect(paged.reads).toHaveLength(2);
    const rest = (await get(a, `/api/audit-reads?limit=50&cursor=${encodeURIComponent(paged.next!)}`, token)).body as AuditReadPage;
    expect([...paged.reads, ...rest.reads].map((r) => r.id)).toEqual(entries(a).slice(0, -2).reverse().map((r) => r.id));
    expect((await get(a, '/api/audit-reads?kind=other', token)).status).toBe(400);
  });

  it('is append-only: no route changes or removes an entry; only the retention sweep does', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await get(a, '/api/audit-reads', token)).status).toBe(200);
    const { store } = a.user();
    expect(Object.keys(store.auditReads).sort()).toEqual(['add', 'list', 'prune']);
    for (const method of ['DELETE', 'PUT', 'PATCH', 'POST']) {
      expect((await rawRequest(a.url, { method, path: '/api/audit-reads', headers: { 'x-hopper-session': token } })).status).toBe(404);
    }
    expect((await a.ui('/ui/api/audit-reads', {}, { token })).status).toBe(404);
    expect(entries(a)).toHaveLength(1);

    // An entry older than the retention is removed by the sweep (the settings' save sweeps at once); a newer one stays.
    store.auditReads.add({ id: 'old', at: '2000-01-01T00:00:00.000Z', reader: { person: 'ada', via: 'ui' }, kind: 'call', record: 'c-1' });
    const saved = await a.ui<{ prunedReads: number }>('/ui/api/agent-call-settings', { readLogRetentionDays: 30 }, { token });
    expect(saved.body.prunedReads).toBe(1);
    expect(entries(a).map((r) => r.kind)).toEqual(['reads']);
  });
});
