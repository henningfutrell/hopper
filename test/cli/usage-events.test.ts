// `hopper usage events [filters]` (issue #3019): the call the operator CLI makes, before any daemon. It reads
// GET /api/usage/events, and with `--job` alone GET /api/jobs/:id/usage, as the UI and an agent do.
import { describe, expect, it } from 'vitest';
import { usageCall } from '../../src/cli-operator-usage.ts';

describe('hopper usage events (issue #3019)', () => {
  it('reads the usage events with the filters it is given', () => {
    expect(usageCall(['events'])).toEqual({ role: 'viewer', path: '/api/usage/events' });
    expect(usageCall(['events', '--repo', 'octo/shed', '--harness', 'claude-code', '--since', '2026-12-01', '--limit', '50']))
      .toEqual({ role: 'viewer', path: '/api/usage/events?repo=octo%2Fshed&harness=claude-code&since=2026-12-01&limit=50' });
    expect(usageCall(['events', '--job', 'j1', '--model', 'claude-opus-5-5'])).toEqual({ role: 'viewer', path: '/api/usage/events?job=j1&model=claude-opus-5-5' });
  });

  it('reads one job\'s events and metering with --job alone', () => {
    expect(usageCall(['events', '--job', 'j1'])).toEqual({ role: 'viewer', path: '/api/jobs/j1/usage' });
  });

  it('refuses a stray word or option, before any call', () => {
    expect(() => usageCall(['events', 'more'])).toThrow(/usage: hopper usage events/);
    expect(() => usageCall(['events', '--by', 'day'])).toThrow(/usage: hopper usage events/);
  });
});
