// Issue #3231 part 2: a wake-on-change monitor kept by a monitor plugin. The hopper makes the fingerprint of what the plugin
// answered; the first check takes the mark, the same fingerprint keeps the job parked, a field that changed wakes it once, and
// `ended` always wakes it. An answer that is no observation is a broken check.
import { describe, expect, it } from 'vitest';
import { MAX_FIELDS, MAX_VALUE, observationProblem, pluginFingerprintOf, pluginMonitorOutcome } from '../../src/domain/plugin-monitors.ts';
import { conditionKey, conditionOf, isMonitor, newCheck } from '../../src/domain/wait-checks.ts';
import { waitOnLabel, waitOnOf } from '../../src/domain/wait-on.ts';
import type { Job } from '../../src/domain/types.ts';
import type { MonitorMark } from '../../src/domain/monitors.ts';

const T0 = Date.parse('2026-12-04T10:00:00.000Z');
const at = (ms: number) => new Date(ms).toISOString();
const URL = 'https://status.example.test/api';

describe('a monitor plugin\'s observation', () => {
  it('is fields of short values; anything else is refused with why', () => {
    expect(observationProblem({ fields: { state: 'up', count: 3, ok: true, none: null }, url: URL })).toBeUndefined();
    expect(observationProblem(undefined)).toBe('the monitor answered no observation');
    expect(observationProblem({ fields: [] })).toBe('the observation has no fields');
    expect(observationProblem({ fields: Object.fromEntries(Array.from({ length: MAX_FIELDS + 1 }, (_, i) => [`f${i}`, i])) })).toMatch(/more than 32 fields/);
    expect(observationProblem({ fields: { body: 'x'.repeat(MAX_VALUE + 1) } })).toMatch(/^field body is no short value/);
    expect(observationProblem({ fields: { n: Number.NaN } })).toMatch(/^field n is no short value/);
    expect(observationProblem({ fields: { o: { nested: 1 } } })).toMatch(/^field o is no short value/);
    expect(observationProblem({ fields: {}, ended: 7 })).toMatch(/^ended is a string/);
  });

  it('has the same fingerprint whatever the order of its fields', () => {
    expect(pluginFingerprintOf({ monitor: 'm', fields: { a: 1, b: 'x' } })).toBe(pluginFingerprintOf({ monitor: 'm', fields: { b: 'x', a: 1 } }));
    expect(pluginFingerprintOf({ monitor: 'm', fields: { a: 1 } })).not.toBe(pluginFingerprintOf({ monitor: 'm', fields: { a: 2 } }));
    expect(pluginFingerprintOf({ monitor: 'm', fields: { a: 1 } })).not.toBe(pluginFingerprintOf({ monitor: 'n', fields: { a: 1 } }));
  });
});

describe('a check of a monitor plugin\'s target', () => {
  const first = pluginMonitorOutcome('uptime', 'payments', { fields: { state: 'up', incidents: 0 }, url: URL }, undefined, T0);

  it('takes the mark at the first check and does not wake the job', () => {
    expect(first).toMatchObject({ met: false, mark: { observed: { monitor: 'uptime', fields: { state: 'up', incidents: 0 } }, observedAt: at(T0) } });
    expect((first as { result: string }).result).toMatch(new RegExp(`^${URL} observed \\(fingerprint [0-9a-f]{16}\\)$`));
  });

  const mark = first.mark as MonitorMark;

  it('stays parked while the fingerprint is the same', () => {
    const again = pluginMonitorOutcome('uptime', 'payments', { fields: { incidents: 0, state: 'up' }, url: URL }, mark, T0 + 60_000);
    expect(again).toEqual({ met: false, result: `${URL} did not change (fingerprint ${mark.fingerprint})` });
  });

  it('wakes the job once on a field that changed, and says which, old and new', () => {
    const changed = pluginMonitorOutcome('uptime', 'payments', { fields: { state: 'down', incidents: 1 }, url: URL }, mark, T0 + 120_000);
    expect(changed).toMatchObject({ met: true, note: `${URL} changed: incidents 0 → 1; state "up" → "down"` });
    const after = pluginMonitorOutcome('uptime', 'payments', { fields: { state: 'down', incidents: 1 }, url: URL }, changed.mark, T0 + 180_000);
    expect(after.met).toBe(false);
  });

  it('a field added or taken away is a change; with no url the target and the monitor are named', () => {
    const changed = pluginMonitorOutcome('uptime', 'payments', { fields: { state: 'up' } }, mark, T0 + 120_000);
    expect(changed).toMatchObject({ met: true, note: 'payments (monitor uptime) changed: incidents 0 → (none)' });
  });

  it('wakes the job when the target ended, at the first check too', () => {
    expect(pluginMonitorOutcome('uptime', 'payments', { fields: {}, url: URL, ended: 'the service was removed' }, undefined, T0)).toMatchObject({ met: true, note: `${URL} ended: the service was removed` });
  });

  it('an answer that is no observation is a broken check, and keeps the mark', () => {
    expect(pluginMonitorOutcome('uptime', 'payments', 'up', mark, T0)).toEqual({ met: false, result: 'monitor uptime cannot read payments: the monitor answered no observation', broken: true });
  });
});

describe('a wait on a monitor plugin, as the job names it', () => {
  it('reads `monitor <instance> <target>`, the target the rest of the line', () => {
    expect(waitOnOf({ for: 'the status page', on: 'monitor uptime payments api' })).toEqual({ kind: 'monitor', monitor: 'uptime', target: 'payments api' });
    expect(waitOnOf({ for: 'x', on: 'monitor status-page https://status.example.test/x' })).toEqual({ kind: 'monitor', monitor: 'status-page', target: 'https://status.example.test/x' });
    expect(waitOnOf({ for: 'x', on: 'monitor uptime' })).toEqual({ kind: 'outside', what: 'monitor uptime' });
    expect(waitOnLabel({ kind: 'monitor', monitor: 'uptime', target: 'payments' })).toBe('payments to change (monitor uptime)');
  });

  it('its condition is plugin_changed, keyed by the monitor and the target, first checked at once', () => {
    const job: Pick<Job, 'id' | 'status' | 'wait' | 'source'> = { id: 'j1', status: 'waiting_on', wait: { for: 'x', since: at(T0), on: { kind: 'monitor', monitor: 'uptime', target: 'payments' } } };
    const condition = conditionOf(job);
    expect(condition).toEqual({ kind: 'plugin_changed', monitor: 'uptime', target: 'payments' });
    expect(conditionKey(condition)).toBe('plugin_changed:uptime:payments');
    expect(isMonitor(condition)).toBe(true);
    expect(newCheck(job, T0 + 1000).nextCheckAt).toBe(at(T0));
  });
});
