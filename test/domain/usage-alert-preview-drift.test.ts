// The "would have fired" preview of a model and price drift rule (issue #3023, part 28): replayed at each model call of a
// job, as the runaway rule is, with the routing policy's test of a model as it is now and the price book's test on the day
// of each call. One alert per model and job, cleared when the window holds no call of that model. Pure.
import { describe, expect, it } from 'vitest';
import type { DriftAlertRule } from '../../src/domain/usage-alert-drift.ts';
import { previewDrift } from '../../src/domain/usage-alert-preview.ts';
import type { ReplayCall } from '../../src/domain/usage-events.ts';

const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const iso = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString();
const range = (minutes: number) => ({ from: iso(minutes), to: iso(0) });

const POLICY: DriftAlertRule = { id: 'drift', kind: 'drift', on: true, severity: 'warning', scope: { kind: 'all' }, check: 'policy', windowMinutes: 10, cooldownMinutes: 0, dailyCap: 20 };
const call = (jobId: string, ago: number, model: string, requestedModel?: string): ReplayCall =>
  ({ jobId, id: `${jobId}-${ago}-${model}`, at: iso(ago), model, ...(requestedModel ? { requestedModel } : {}), tokens: 10, costUsd: 0.01, retries: 0, input: 5, output: 5, cacheRead: 0, cacheWrite: 0 });
const sonnetOnly = () => ({ allowed: (m: string) => m === '' || m.includes('sonnet'), priced: () => true });
const noRepo = (): undefined => undefined;

describe('previewDrift (issue #3023, part 28)', () => {
  it('raises one alert per model the policy does not allow, at the call that first ran it, and clears it when the window no longer holds it', () => {
    const calls = [call('j1', 50, 'claude-opus-5-5'), call('j1', 49, 'claude-opus-5-5'), call('j1', 48, 'claude-mystery-9'), call('j1', 30, 'claude-sonnet-5-5')];
    const p = previewDrift(POLICY, calls, noRepo, sonnetOnly, range(60));
    expect(p).toMatchObject({ rule: 'drift', kind: 'drift', previewed: true, raised: 2 });
    expect(p.alerts.map((a) => [a.raisedAt, a.clearedAt, a.cleared, a.used, a.unit])).toEqual([
      [iso(48), iso(30), 'under', 1, 'calls'],
      [iso(50), iso(30), 'under', 1, 'calls'],
    ]);
    expect(p.alerts[1]!.text).toBe('The job ran model claude-opus-5-5, which its routing policy does not allow: 1 model call in 10 minutes.');
  });

  it('tests each job with its own policy, and a model that serves the allowed one the job asked for is no miss', () => {
    const calls = [call('j1', 50, 'claude-opus-5-5'), call('j2', 50, 'claude-opus-5-5'), call('j3', 50, 'claude-sonnet-5-5', 'sonnet')];
    const testsOf = (jobId: string) => ({ allowed: (m: string) => jobId === 'j2' || m.includes('sonnet'), priced: () => true });
    const p = previewDrift(POLICY, calls, noRepo, testsOf, range(60));
    expect(p.raised).toBe(1);
    expect(p.alerts[0]).toMatchObject({ jobId: 'j1', subject: 'job:j1' });
  });

  it('tests a price on the day of each call, and never the agent\'s own default', () => {
    const rule: DriftAlertRule = { ...POLICY, id: 'unpriced', check: 'unpriced' };
    const priced = (m: string, at: string) => m !== 'claude-new-1' || at >= iso(40);
    const calls = [call('j1', 50, 'claude-new-1'), call('j1', 45, 'claude-code:default'), call('j1', 30, 'claude-new-1')];
    const p = previewDrift(rule, calls, noRepo, () => ({ allowed: () => true, priced }), range(60));
    expect(p.raised).toBe(1);
    expect(p.alerts[0]).toMatchObject({ raisedAt: iso(50), clearedAt: iso(30), cleared: 'under' });
  });

  it('raises a served alert for a model other than the one asked for', () => {
    const rule: DriftAlertRule = { ...POLICY, id: 'served', check: 'served' };
    const calls = [call('j1', 50, 'claude-sonnet-5-5', 'sonnet'), call('j1', 49, 'claude-opus-5-5', 'sonnet')];
    const p = previewDrift(rule, calls, noRepo, sonnetOnly, range(60));
    expect(p.raised).toBe(1);
    expect(p.alerts[0]!.text).toBe('The job asked for model sonnet, and model claude-opus-5-5 served 1 model call in 10 minutes.');
  });

  it('replays a repository rule over its repository\'s jobs only, and reads the calls before the range for the first windows', () => {
    const rule: DriftAlertRule = { ...POLICY, scope: { kind: 'repo', repo: 'owner/a' } };
    const calls = [call('j1', 65, 'claude-opus-5-5'), call('j1', 58, 'claude-sonnet-5-5'), call('j2', 50, 'claude-opus-5-5')];
    const p = previewDrift(rule, calls, (id) => (id === 'j1' ? 'owner/a' : 'owner/b'), sonnetOnly, range(60));
    // The opus call 65 minutes ago is in the window of the call 58 minutes ago: raised then, inside the range.
    expect(p.raised).toBe(1);
    expect(p.alerts[0]).toMatchObject({ jobId: 'j1', repo: 'owner/a', raisedAt: iso(58) });
  });
});
