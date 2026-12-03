// Usage alerts as the usage receiver keeps each call (issue #3023 part 9), over the real daemon and the fake herdr: with the
// receiver on, the model calls a job's Claude exports to `POST /job/otel/v1/logs` are checked by the alert rules at once, not
// at the job's next checkpoint. A job that loops on one tool call raises its runaway alert within one minute of the calls, and
// parks only when its rule's action is park. A batch of nothing new checks nothing.
import { homedir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { proxyToken } from '../../src/github-proxy/token.ts';
import { createFakeHerdrClient } from '../../src/executors/herdr/index.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const WORKING = { steps: ['● Sanding'], output: [], end: 'working' as const };
const EXECUTORS = [{ name: 'test', plugin: 'test' }, { name: 'herdr-claude', plugin: 'herdr-claude', options: { pollMs: 10, idleNudgeMs: 5000, promptSteadyMs: 100 } }];
const item = { executor: 'herdr-claude', prompt: 'Paint the shed', env: {} };
const RUNAWAY = { id: 'loop', kind: 'runaway', on: true, severity: 'critical', scope: { kind: 'all' }, metric: 'calls', limit: 3, windowMinutes: 10, action: 'notify', cooldownMinutes: 60, dailyCap: 20 };

const s = (key: string, v: string) => ({ key, value: { stringValue: v } });
const n = (key: string, v: number) => ({ key, value: { intValue: v } });
/** `count` model calls of one loop, a second apart, ending now: each the same small call, as a loop on one tool call makes. */
const loop = (from: number, count: number) => ({
  resourceLogs: [{
    resource: { attributes: [s('service.name', 'claude-code')] },
    scopeLogs: [{ scope: { name: 'com.anthropic.claude_code.events' }, logRecords: Array.from({ length: count }, (_, i) => ({
      body: { stringValue: 'claude_code.api_request' },
      attributes: [
        s('session.id', 'sess-loop'), s('event.name', 'api_request'), s('event.timestamp', new Date(Date.now() - (count - i) * 1000).toISOString()),
        s('prompt.id', 'prompt-1'), s('request_id', `req_loop_${from + i}`), s('model', 'claude-opus-5-5'), n('input_tokens', 10), n('output_tokens', 10), n('duration_ms', 300),
      ],
    })) }],
  }],
});

async function looping(action: 'notify' | 'park') {
  const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [WORKING, WORKING], repositories: [`${homedir()}/shed`] });
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath, plugins: { executors: EXECUTORS, machines: [{ name: 'local', plugin: 'local', options: { lanes: 1, workTree: '~/shed' } }] }, seams: { herdr } });
  apps.push(a);
  a.user().store.settings.setUsageEvents({ off: [], retentionDays: 90, receiver: ['claude-code'], proxy: [] });
  const token = await a.login();
  expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [{ ...RUNAWAY, action }] }, { token })).status).toBe(200);
  const job = await a.pull({}, item);
  await a.waitForStatus(job.id, 'running');
  await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });
  const bearer = proxyToken(a.user().store.settings.getLinkKey()!.privateKey, a.user().user.id, job.id);
  const send = async (body: unknown): Promise<void> => {
    const res = await fetch(`${a.url}/job/otel/v1/logs`, { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(res.status).toBe(200);
  };
  return { a, jobId: job.id, send };
}

describe('usage alerts as the usage receiver keeps each call (issue #3023, part 9)', () => {
  it('a job that loops on one tool call raises its runaway alert within one minute, with no checkpoint, and only notifies', async () => {
    const { a, jobId, send } = await looping('notify');
    const sentAt = Date.now();
    await send(loop(0, 2));
    expect(await a.events('types=usage_alert.raised')).toEqual([]);
    await send(loop(2, 2));
    const raised = await waitFor(async () => { const r = await a.events('types=usage_alert.raised'); return r.length > 0 ? r : undefined; }, { what: 'the runaway alert', timeoutMs: 20_000 });
    expect(Date.now() - sentAt).toBeLessThan(60_000);
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({ jobId, data: { rule: 'loop', kind: 'runaway', metric: 'calls', action: 'notify', used: 4, cap: 3 } });
    // The same batch sent again keeps nothing new and raises nothing.
    await send(loop(2, 2));
    expect(await a.events('types=usage_alert.raised')).toHaveLength(1);
    expect((await a.job(jobId)).status).toBe('running');
  });

  it('parks the job, as the budget pause parks it, only when its rule\'s action is park', async () => {
    const { a, jobId, send } = await looping('park');
    await send(loop(0, 4));
    const parked = await a.waitForStatus(jobId, 'parked', 20_000);
    expect(parked.budgetPaused?.why).toBe('The job made 4 model calls in 10 minutes, at the limit of 3 or over it. Its rule parks it.');
    expect(await a.events('types=usage_alert.raised')).toHaveLength(1);
  });
});
