// Issue #3175 part 5: a wait on the Signals about one entity link, swept by the wait checks against the real database. The
// check reads the hopper's own Signals, no source. While no new Signal names the link the job stays parked, past its check-in
// too; a Signal recorded after the wait began wakes it once, and the fingerprint it woke for is recorded.
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExecutorRegistry, UserStore } from '../../src/domain/ports.ts';
import type { SignalDraft } from '../../src/domain/signals.ts';
import type { Job } from '../../src/domain/types.ts';
import { SIGNAL_MAX_EVERY_MS } from '../../src/domain/wait-checks.ts';
import { dueSignalWaits } from '../../src/engine/signals.ts';
import { createWaitChecks } from '../../src/engine/wait-checks.ts';
import { openUserStore } from '../../src/store/user-store.ts';
import { testDatabaseUrl } from '../support/database.ts';

const T0 = Date.parse('2026-12-03T10:00:00.000Z');
let now = T0;
const clock = { now: () => new Date(now) };
const opened: UserStore[] = [];
const noExecutors = { get: () => undefined, names: () => [] } as unknown as ExecutorRegistry;

afterEach(() => {
  for (const s of opened.splice(0)) s.close();
  now = T0;
});

function hopper() {
  const store = openUserStore({ url: testDatabaseUrl(), clock, idGen: randomUUID });
  opened.push(store);
  const checks = createWaitChecks({
    store, clock, executors: noExecutors, stopping: () => false, trigger: () => {}, ownCommandGraceMs: 300_000,
    waitReads: { async endedWatched() { return []; } },
  }, { owner: randomUUID() });
  return { store, checks };
}

const draft = (key: string, ref: string): SignalDraft => ({
  key, sourceType: 'signed-webhook', source: 'alerts', summary: 'Alarm fired', links: [{ kind: 'incident', ref }],
  payload: {}, provenance: { author: '' }, trust: 'pending', priority: 50, hot: false, wait: false,
});

function waitingJob(store: UserStore): Job {
  const job = store.jobs.create({ executor: 'x', payload: {} }, 50, { source: 's', kind: 'github', key: 'https://github.com/octo/tools/issues/7', repo: 'octo/tools', number: 7 });
  return store.jobs.update(job.id, { status: 'waiting_on', wait: { for: 'the alarm to clear', since: new Date(now).toISOString(), on: { kind: 'signal', link: { kind: 'incident', ref: 'pd-42' } }, checkLine: 'in 5m' } });
}

const ended = (s: UserStore, id: string) => s.events.recent(50, ['job.wait_ended'], id);

describe('a wake-on-change monitor on the Signals about one entity link (issue #3175 part 5)', () => {
  it('stays parked while no new Signal names the link; a new one wakes it once', async () => {
    const { store, checks } = hopper();
    store.signals.record(draft('signed-webhook:alerts:old', 'pd-42'), 'sig_old', new Date(T0 - 60_000).toISOString());
    const job = waitingJob(store);

    await checks.run();
    const first = store.jobs.get(job.id)!.wait!.check!;
    expect(first).toMatchObject({ condition: { kind: 'signal_received', link: { kind: 'incident', ref: 'pd-42' } }, monitor: { observed: { signal: 'sig_old' } } });
    // A Signal about another incident changes nothing.
    store.signals.record(draft('signed-webhook:alerts:other', 'pd-7'), 'sig_other', new Date(T0 + 1000).toISOString());
    for (now = T0; now < T0 + 3 * 3600_000; now += SIGNAL_MAX_EVERY_MS / 2) await checks.run();
    expect(store.jobs.get(job.id)!.status).toBe('waiting_on');
    expect(ended(store, job.id)).toHaveLength(0);

    store.signals.record(draft('signed-webhook:alerts:new', 'pd-42'), 'sig_new', new Date(now).toISOString());
    now += SIGNAL_MAX_EVERY_MS;
    await checks.run();
    expect(store.jobs.get(job.id)!.status).toBe('queued');
    const data = ended(store, job.id)[0]!.data as { note: string; check: string };
    expect(data.note).toContain('a new Signal about incident:pd-42 came: sig_new from signed-webhook alerts');
    expect(data.note).not.toContain('Alarm fired');
    expect(data.check).toMatch(/^signal_received:incident:pd-42@[0-9a-f]{16}$/);
  });

  it('the fast path (part 6): a new Signal makes the check due now, so the next pass wakes the job, not a pass minutes later', async () => {
    const { store, checks } = hopper();
    const job = waitingJob(store);
    await checks.run();
    const mark = store.jobs.get(job.id)!.wait!.check!;
    expect(Date.parse(mark.nextCheckAt)).toBeGreaterThan(now);

    now += 1000;
    const { signal: other } = store.signals.record(draft('signed-webhook:alerts:other', 'pd-7'), 'sig_other', new Date(now).toISOString());
    expect(dueSignalWaits({ store, clock }, other)).toEqual([]);
    expect(store.jobs.get(job.id)!.wait!.check!.nextCheckAt).toBe(mark.nextCheckAt);

    const { signal } = store.signals.record(draft('signed-webhook:alerts:new', 'pd-42'), 'sig_new', new Date(now).toISOString());
    expect(dueSignalWaits({ store, clock }, signal)).toEqual([job.id]);
    expect(store.jobs.get(job.id)!.wait!.check!.nextCheckAt).toBe(new Date(now).toISOString());
    await checks.run();
    expect(store.jobs.get(job.id)!.status).toBe('queued');
    expect((ended(store, job.id)[0]!.data as { check: string }).check).toMatch(/^signal_received:incident:pd-42@/);
  });
});
