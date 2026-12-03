// Issue #3164 part 1: through the real daemon, each item a job source offers is recorded as a Signal, the durable intake
// record of a work trigger, keyed by the item's key. The item becomes work as before and lands in the waiting room; an item
// offered again, or run again, keeps its one Signal, which lists each job it made. `GET /api/waiting-room/signals` reads them,
// with the groups of Signals that share an entity link.
import { afterEach, describe, expect, it } from 'vitest';
import type { IntakeSignal, SignalGroup } from '../../src/domain/signals.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(1) }, seams: { waitingRoom: 'wait' } });
  return t;
}

type Read = { signals: IntakeSignal[]; groups: SignalGroup[] };
const read = async (a: TestApp, q = ''): Promise<Read> => (await a.api<Read>('GET', `/api/waiting-room/signals${q}`)).body;

describe('Signals (issue #3164)', () => {
  it('an offered item is a Signal with its dedupe key and its job, and its job still waits in the room', async () => {
    const a = await boot();
    const key = 'https://github.com/octo/app/issues/5';
    const job = await a.pull({ op: 'echo' }, { key, url: key, repo: 'octo/app', number: 5, title: 'Fix it', labels: ['hopper', 'hopper:hot'] });
    const { signals } = await read(a);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      key, source: 'manual', sourceType: 'manual', summary: 'Fix it', url: key, trust: 'unjudged', hot: true, wait: false, jobIds: [job.id],
      links: [{ kind: 'repo', ref: 'octo/app' }, { kind: 'issue', ref: 'octo/app#5' }],
    });
    expect(signals[0]!.id).toMatch(/^sig_/);
    await a.waitForStatus(job.id, 'finished'); // the hot tag still sends it on
  });

  it('an item offered again keeps one Signal, which lists each job it made', async () => {
    const a = await boot();
    const key = 'https://github.com/octo/app/issues/6';
    const offer = { key, url: key, repo: 'octo/app', number: 6, labels: ['hopper'] };
    const first = await a.pull({ op: 'echo' }, offer);
    await a.pull({ op: 'echo' }, offer); // its job waits in the room: no second job
    expect((await read(a)).signals).toMatchObject([{ key, jobIds: [first.id] }]);
    const token = await a.login();
    expect((await a.ui('/ui/api/waiting-room/release', { jobIds: [first.id] }, { token })).status).toBe(200);
    await a.waitForStatus(first.id, 'finished');
    const second = await a.pull({ op: 'echo' }, offer); // offered again after its job ended: a new job of the same item
    expect(second.id).not.toBe(first.id);
    const { signals } = await read(a);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.jobIds).toEqual([first.id, second.id]);
  });

  it('groups Signals that share an entity link, and filters by a link', async () => {
    const a = await boot();
    const pr = 'https://github.com/octo/app/pull/9';
    await a.pull({ op: 'echo' }, { key: 'https://github.com/octo/app/issues/1', url: 'https://github.com/octo/app/issues/1', repo: 'octo/app', number: 1, linkedPulls: [{ url: pr, trusted: true }], origin: 'trusted' });
    await a.pull({ op: 'echo' }, { key: pr, url: pr, repo: 'octo/app', number: 9 });
    await a.pull({ op: 'echo' }, { key: 'https://github.com/octo/app/issues/2', url: 'https://github.com/octo/app/issues/2', repo: 'octo/app', number: 2 });
    const all = await read(a);
    expect(all.signals).toHaveLength(3);
    expect(all.groups).toHaveLength(1);
    expect(all.groups[0]!.link).toEqual({ kind: 'pull-request', ref: 'octo/app#9' });
    expect(all.groups[0]!.signalIds).toHaveLength(2);
    const linked = await read(a, '?link=pull-request:octo/app%239');
    expect(linked.signals.map((s) => s.key).sort()).toEqual(['https://github.com/octo/app/issues/1', pr]);
    expect((await a.api('GET', '/api/waiting-room/signals?link=nope')).status).toBe(400);
  });
});
