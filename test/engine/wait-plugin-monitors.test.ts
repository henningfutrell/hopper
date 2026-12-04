// Issue #3231 part 2: a wait on a monitor plugin's target (`on: monitor <instance> <target>`), swept by the wait checks against
// the real database. The first check takes the mark; while what the monitor reads keeps its fingerprint the job stays parked; a
// field that changed wakes it once. A monitor that is not configured, or throws, makes the check broken; the job stays parked.
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { MonitorObservation } from '../../src/domain/plugin-monitors.ts';
import type { ExecutorRegistry, UserStore } from '../../src/domain/ports.ts';
import type { Job } from '../../src/domain/types.ts';
import { MAX_EVERY_MS } from '../../src/domain/wait-checks.ts';
import { createWaitChecks } from '../../src/engine/wait-checks.ts';
import { openUserStore } from '../../src/store/user-store.ts';
import { testDatabaseUrl } from '../support/database.ts';

const T0 = Date.parse('2026-12-04T10:00:00.000Z');
let now = T0;
const clock = { now: () => new Date(now) };
const opened: UserStore[] = [];
const noExecutors = { get: () => undefined, names: () => [] } as unknown as ExecutorRegistry;

afterEach(() => {
  for (const s of opened.splice(0)) s.close();
  now = T0;
});

/** A hopper whose monitor `uptime` answers `read()`; any other name is no monitor. */
function hopper(read: () => MonitorObservation) {
  const store = openUserStore({ url: testDatabaseUrl(), clock, idGen: randomUUID });
  opened.push(store);
  const asked: string[] = [];
  const checks = createWaitChecks({
    store, clock, executors: noExecutors, stopping: () => false, trigger: () => {}, ownCommandGraceMs: 300_000,
    waitReads: { async endedWatched() { return []; }, async monitorPlugin(_job, name, target) { asked.push(`${name} ${target}`); return name === 'uptime' ? read() : undefined; } },
  }, { owner: randomUUID() });
  return { store, checks, asked };
}

function waitingJob(store: UserStore, monitor = 'uptime'): Job {
  const job = store.jobs.create({ executor: 'x', payload: {} }, 50);
  return store.jobs.update(job.id, { status: 'waiting_on', wait: { for: 'the payments service', since: new Date(now).toISOString(), on: { kind: 'monitor', monitor, target: 'payments' } } });
}

const ended = (s: UserStore, id: string) => s.events.recent(50, ['job.wait_ended'], id);

describe('a wait on a monitor plugin\'s target (issue #3231 part 2)', () => {
  it('stays parked while the fingerprint is the same; a field that changed wakes it once', async () => {
    let obs: MonitorObservation = { fields: { state: 'up' }, url: 'https://status.example.test/payments' };
    const a = hopper(() => obs);
    const job = waitingJob(a.store);

    await a.checks.run();
    const first = a.store.jobs.get(job.id)!.wait!.check!;
    expect(first).toMatchObject({ condition: { kind: 'plugin_changed', monitor: 'uptime', target: 'payments' }, monitor: { observed: { monitor: 'uptime', fields: { state: 'up' } } } });
    expect(a.asked).toEqual(['uptime payments']);
    for (now = T0; now < T0 + 3 * 3600_000; now += MAX_EVERY_MS / 3) await a.checks.run();
    expect(a.store.jobs.get(job.id)!.status).toBe('waiting_on');
    expect(ended(a.store, job.id)).toHaveLength(0);

    obs = { ...obs, fields: { state: 'down' } };
    now += MAX_EVERY_MS;
    await a.checks.run();
    expect(a.store.jobs.get(job.id)!.status).toBe('queued');
    expect(ended(a.store, job.id)[0]!.data).toMatchObject({
      note: 'https://status.example.test/payments changed: state "up" → "down"', check: expect.stringMatching(/^plugin_changed:uptime:payments@[0-9a-f]{16}$/),
    });
  });

  it('a monitor that is not configured: the check says so, is broken, and the job stays parked', async () => {
    const a = hopper(() => ({ fields: {} }));
    const job = waitingJob(a.store, 'gone');
    await a.checks.run();
    expect(a.store.jobs.get(job.id)).toMatchObject({ status: 'waiting_on', wait: { check: { result: 'the hopper cannot read payments through monitor gone now: no monitor gone runs', brokenAt: new Date(now).toISOString() } } });
  });

  it('a monitor that throws: the check is broken with its error', async () => {
    const a = hopper(() => { throw new Error('status page answered 503'); });
    const job = waitingJob(a.store);
    await a.checks.run();
    expect(a.store.jobs.get(job.id)!.wait!.check).toMatchObject({ result: 'the hopper cannot read payments through monitor uptime now: status page answered 503' });
  });
});
