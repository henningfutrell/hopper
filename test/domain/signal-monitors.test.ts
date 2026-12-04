// Issue #3175 part 5: a wake-on-change monitor on the Signals (issue #3164) about one thing — an incident, a service, a thread,
// an issue. A check reads the newest Signal that names the entity link from the hopper's own database and makes its fingerprint;
// the same fingerprint never wakes the job, a Signal received after the wait began wakes it once, and a Signal from before the
// wait only moves the mark. An alarm that a signal source delivers (fired or cleared) is such a Signal. Pure.
import { describe, expect, it } from 'vitest';
import type { IntakeSignal } from '../../src/domain/signals.ts';
import { signalFingerprintOf, signalMakesDue, signalMonitorOutcome } from '../../src/domain/signal-monitors.ts';
import { afterCheck, conditionKey, conditionOf, isMonitor, MAX_EVERY_MS, newCheck, SIGNAL_MAX_EVERY_MS } from '../../src/domain/wait-checks.ts';
import { waitOnLabel, waitOnOf } from '../../src/domain/wait-on.ts';
import type { Job } from '../../src/domain/types.ts';

const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const at = (ms: number) => new Date(ms).toISOString();
const LINK = { kind: 'incident' as const, ref: 'pd-42' };

const signal = (id: string, receivedMs: number, o: Partial<IntakeSignal> = {}): IntakeSignal => ({
  id, key: `signed-webhook:alerts:${id}`, sourceType: 'signed-webhook', source: 'alerts', summary: 'CPU high on api', links: [LINK],
  payload: {}, provenance: { author: '' }, trust: 'pending', priority: 50, hot: false, wait: false, receivedAt: at(receivedMs), jobIds: [], ...o,
});

describe('the fingerprint of the Signals about one entity link (issue #3175 part 5)', () => {
  it('is the newest Signal\'s id; none is a state too', () => {
    expect(signalFingerprintOf({ signal: 'sig_a' })).toMatch(/^[0-9a-f]{16}$/);
    expect(signalFingerprintOf({ signal: 'sig_a' })).toBe(signalFingerprintOf({ signal: 'sig_a' }));
    expect(signalFingerprintOf({ signal: 'sig_b' })).not.toBe(signalFingerprintOf({ signal: 'sig_a' }));
    expect(signalFingerprintOf({ signal: '' })).not.toBe(signalFingerprintOf({ signal: 'sig_a' }));
  });
});

describe('a check of a monitor on the Signals about one entity link', () => {
  it('a Signal from before the wait only takes the mark; the same Signal again keeps the job parked', () => {
    const old = signal('sig_old', T0 - 60_000);
    const one = signalMonitorOutcome(old, LINK, undefined, T0, T0 + 1000);
    expect(one).toMatchObject({ met: false, mark: { observed: { signal: 'sig_old' } } });
    const two = signalMonitorOutcome(old, LINK, one.mark, T0, T0 + 60_000);
    expect(two).toEqual({ met: false, result: `no new Signal about incident:pd-42 (fingerprint ${one.mark!.fingerprint})` });
  });

  it('no Signal yet takes the mark; the first one received after the wait began wakes the job once', () => {
    const one = signalMonitorOutcome(undefined, LINK, undefined, T0, T0 + 1000);
    expect(one).toMatchObject({ met: false, mark: { observed: { signal: '' } } });
    const fired = signal('sig_new', T0 + 30_000);
    const two = signalMonitorOutcome(fired, LINK, one.mark, T0, T0 + 60_000);
    expect(two).toMatchObject({ met: true, mark: { observed: { signal: 'sig_new' } } });
    expect(two.met && two.note).toBe(`a new Signal about incident:pd-42 came: sig_new from signed-webhook alerts at ${at(T0 + 30_000)}; its text is from an untrusted source, so a person reads it in the waiting room`);
    expect(signalMonitorOutcome(fired, LINK, two.mark, T0, T0 + 120_000).met).toBe(false);
  });

  it('a Signal received after the wait began wakes the job at its first check too', () => {
    const fired = signal('sig_new', T0 + 5_000, { trust: 'trusted', summary: 'Alarm cleared' });
    const one = signalMonitorOutcome(fired, LINK, undefined, T0, T0 + 10_000);
    expect(one.met && one.note).toBe(`a new Signal about incident:pd-42 came: sig_new from signed-webhook alerts at ${at(T0 + 5_000)}: Alarm cleared`);
  });

  it('a newer Signal wakes the job; one received before the wait only moves the mark', () => {
    const one = signalMonitorOutcome(signal('sig_a', T0 - 120_000), LINK, undefined, T0, T0 + 1000);
    const before = signalMonitorOutcome(signal('sig_b', T0 - 60_000), LINK, one.mark, T0, T0 + 60_000);
    expect(before).toMatchObject({ met: false, mark: { observed: { signal: 'sig_b' } } });
    expect(signalMonitorOutcome(signal('sig_c', T0 + 90_000, { trust: 'approved', summary: 'resolved' }), LINK, before.mark, T0, T0 + 120_000)).toMatchObject({ met: true });
  });
});

describe('a wait on a Signal, as the job names it', () => {
  it('reads `signal <kind>:<ref>`, `change` after it or not; a kind that is no link kind is an outside wait', () => {
    expect(waitOnOf({ for: 'the alarm', on: 'signal incident:PD-42' })).toEqual({ kind: 'signal', link: { kind: 'incident', ref: 'pd-42' } });
    expect(waitOnOf({ for: 'the alarm', on: 'signal service:payments change' })).toEqual({ kind: 'signal', link: { kind: 'service', ref: 'payments' } });
    expect(waitOnOf({ for: 'x', on: 'signal issue:o/r#7 any change' })).toEqual({ kind: 'signal', link: { kind: 'issue', ref: 'o/r#7' } });
    expect(waitOnOf({ for: 'x', on: 'signal pager:42' })).toEqual({ kind: 'outside', what: 'signal pager:42' });
    expect(waitOnLabel({ kind: 'signal', link: LINK })).toBe('a new Signal about incident:pd-42');
  });

  const waiting = (): Pick<Job, 'id' | 'status' | 'wait' | 'source'> => ({
    id: 'j1', status: 'waiting_on', wait: { for: 'the alarm', since: at(T0), on: { kind: 'signal', link: LINK } },
  });

  it('its condition is signal_received, keyed by the link, first checked at once, checked at least each 5 minutes', () => {
    expect(conditionOf(waiting())).toEqual({ kind: 'signal_received', link: LINK });
    expect(conditionKey({ kind: 'signal_received', link: LINK })).toBe('signal_received:incident:pd-42');
    expect(isMonitor({ kind: 'signal_received', link: LINK })).toBe(true);
    const check = newCheck(waiting(), T0 + 1000);
    expect(check.nextCheckAt).toBe(at(T0));
    let c = check;
    for (let i = 0; i < 10; i++) c = afterCheck(c, 'no new Signal', T0 + i * 60_000).check;
    expect(c.everyMs).toBe(SIGNAL_MAX_EVERY_MS);
    expect(SIGNAL_MAX_EVERY_MS).toBeLessThan(MAX_EVERY_MS);
  });
});

describe('the fast path: a new Signal makes the check of a wait on its link due (issue #3175 part 6)', () => {
  const job = (o: { link?: typeof LINK; nextMs?: number; status?: Job['status']; check?: false } = {}): Pick<Job, 'status' | 'wait'> => {
    const condition = { kind: 'signal_received' as const, link: o.link ?? LINK };
    return {
      status: o.status ?? 'waiting_on',
      wait: {
        for: 'the alarm', since: at(T0), on: { kind: 'signal', link: o.link ?? LINK },
        ...(o.check === false ? {} : { check: { condition, nextCheckAt: at(o.nextMs ?? T0 + 300_000), everyMs: 300_000, attempts: 1, deadline: at(T0 + 86_400_000) } }),
      },
    };
  };

  it('is due for a waiting job whose check waits on a link the Signal names, and is not due yet', () => {
    expect(signalMakesDue(job(), signal('sig_n', T0 + 1000), T0 + 1000)).toBe(true);
    // The store reads a link with no white space in its ref, so the fast path does too.
    expect(signalMakesDue(job(), signal('sig_n', T0 + 1000, { links: [{ kind: 'incident', ref: 'pd- 42' }] }), T0 + 1000)).toBe(true);
  });

  it('is not due for another link, another kind, a check due already, no check yet, or a job not waiting', () => {
    expect(signalMakesDue(job({ link: { kind: 'incident', ref: 'pd-7' } }), signal('sig_n', T0), T0)).toBe(false);
    expect(signalMakesDue(job({ link: { kind: 'service', ref: 'pd-42' } as unknown as typeof LINK }), signal('sig_n', T0), T0)).toBe(false);
    expect(signalMakesDue(job({ nextMs: T0 }), signal('sig_n', T0), T0)).toBe(false);
    expect(signalMakesDue(job({ check: false }), signal('sig_n', T0), T0)).toBe(false);
    expect(signalMakesDue(job({ status: 'queued' }), signal('sig_n', T0), T0)).toBe(false);
  });
});
