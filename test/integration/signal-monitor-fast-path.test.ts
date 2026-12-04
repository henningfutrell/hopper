// Issue #3175 part 6: the fast path of a wait on the Signals about one entity link, through the real daemon. A job waits on
// `signal incident:<ref>`; its first check takes its mark, and its next check is a minute later. A signed webhook's delivery
// that names the incident makes that check due at once, so the next tick wakes the job, not the check a minute later.
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { rawRequest } from '../support/http.ts';
import { waitFor } from '../support/wait.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

const sign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

describe('a new Signal wakes a job that waits on its link at once (issue #3175 part 6)', () => {
  it('a delivery that names the incident ends the wait before the next scheduled check', async () => {
    const db = tempDbPath();
    cleanup = db.cleanup;
    const jobSources = [{ name: 'alerts', plugin: 'signed-webhook', options: { executor: 'test', pollSeconds: 3600 } }];
    t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(1), jobSources }, seams: { waitingRoom: 'wait' } });
    const a = t;
    const token = await a.login();
    const secret = (await a.ui<{ generatedSecret: string }>('/ui/api/waiting-room/signal-webhooks', { source: 'alerts', action: 'make' }, { token })).body.generatedSecret;

    const { store } = a.user();
    const created = store.jobs.create({ executor: 'test', payload: {} }, 50, { source: 'manual', kind: 'manual', key: 'manual:fast-path' });
    const job = store.jobs.update(created.id, { status: 'waiting_on', wait: { for: 'the alarm', since: new Date().toISOString(), on: { kind: 'signal', link: { kind: 'incident', ref: 'inc-7' } } } });
    const marked = await waitFor(() => store.jobs.get(job.id)?.wait?.check?.monitor && store.jobs.get(job.id)!.wait!.check!, { what: 'the first check takes its mark' });
    expect(Date.parse(marked.nextCheckAt) - Date.now()).toBeGreaterThan(30_000);

    const body = JSON.stringify({ id: 'alarm-1', title: 'Checkout errors above 5%', body: 'Errors.', links: [{ kind: 'incident', ref: 'INC-7' }] });
    const r = await rawRequest(a.url, { method: 'POST', path: '/signals/webhook/alerts', body, headers: { 'content-type': 'application/json', 'x-hopper-signature-256': sign(secret, body) } });
    expect(r.status).toBe(202);

    const woke = await waitFor(() => store.events.recent(5, ['job.wait_ended'], job.id)[0], { timeoutMs: 15_000, what: 'the wait ends' });
    expect((woke.data as { check: string }).check).toMatch(/^signal_received:incident:inc-7@/);
  });
});
