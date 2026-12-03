// The "would have fired" preview of the spike rule per job (issue #3023, part 31): replayed at each model call of a job as
// the live rule is at its checkpoints — the job's rate a minute in the window that ends at the call, against the usual
// minute: the median use of a job's minute with use, in the `baselineDays` before the window, of the jobs of the job's
// repository, every job's when it has none —, from the calls the preview read. Pure.
import { describe, expect, it } from 'vitest';
import { minuteBaselinesOf } from '../../src/domain/usage-alert-preview-baseline.ts';
import { previewJobSpike } from '../../src/domain/usage-alert-preview.ts';
import type { SpikeAlertRule } from '../../src/domain/usage-alert-spike.ts';
import type { ReplayCall } from '../../src/domain/usage-events.ts';

const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const MIN = 60_000, DAY = 1440;
const iso = (minutesAgo: number): string => new Date(NOW - minutesAgo * MIN).toISOString();
const range = (minutes: number) => ({ from: iso(minutes), to: iso(0) });
const noRepo = (): undefined => undefined;

let n = 0;
const call = (jobId: string, ago: number, tokens: number, costUsd = 0): ReplayCall =>
  ({ jobId, id: `c${++n}`, at: iso(ago), model: 'claude-opus-5-5', harness: 'claude-code', reasoning: 0, tokens, costUsd, retries: 0, input: tokens, output: 0, cacheRead: 0, cacheWrite: 0 });
/** The calls in the order the preview reads them: by job, then time, then id. */
const ordered = (calls: ReplayCall[]): ReplayCall[] => [...calls].sort((a, b) => a.jobId.localeCompare(b.jobId) || Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));

const RULE: SpikeAlertRule = {
  id: 'spike-job-tokens', kind: 'spike', per: 'job', on: true, severity: 'info', scope: { kind: 'all' }, metric: 'tokens', windowMinutes: 5, baselineDays: 1,
  multiple: 5, minimum: 2_000, cooldownMinutes: 0, dailyCap: 20,
};

describe('minuteBaselinesOf (issue #3023, part 31)', () => {
  it('takes the median of the jobs\' minutes with use in the days before the window, of the job\'s repository', () => {
    const calls = ordered([
      // a1's minutes: 1,000 (two calls in one minute), 3,000, then 500 + 500 in one minute; one call before the baseline.
      call('a1', DAY + 30, 9_000), call('a1', 300.2, 600), call('a1', 300.1, 400), call('a1', 200, 3_000), call('a1', 100.5, 500), call('a1', 100.4, 500),
      // a1's own window: not in its baseline.
      call('a1', 3, 99_000),
      // b1 is of another repository.
      call('b1', 50, 50_000),
    ]);
    const repoOf = (id: string): string => (id.startsWith('a') ? 'owner/a' : 'owner/b');
    expect(minuteBaselinesOf(RULE, calls, repoOf)('a1', NOW)).toEqual({ minutes: 3, tokens: 1_000, costUsd: 0 });
    // With no repository, every job's minutes: 1,000, 3,000, 1,000 and 50,000; 99,000 is in the window still.
    expect(minuteBaselinesOf(RULE, calls, noRepo)('a1', NOW)).toEqual({ minutes: 4, tokens: 2_000, costUsd: 0 });
  });

  it('moves the range forward: a minute leaves when the range passes its calls, in part when it passes some of them', () => {
    // Two calls in one minute (4,000), then one of 4,000 a long time later.
    const calls = ordered([call('a1', DAY + 4.9, 1_000), call('a1', DAY + 4.2, 3_000), call('a1', 100, 4_000)]);
    const at = minuteBaselinesOf(RULE, calls, noRepo);
    // At NOW the baseline is [1 day and 5 minutes ago, 5 minutes ago).
    expect(at('a1', NOW)).toEqual({ minutes: 2, tokens: 4_000, costUsd: 0 });
    // Half a minute later the first call has left the range, and its minute holds the second call only.
    expect(at('a1', NOW + 0.5 * MIN)).toEqual({ minutes: 2, tokens: 3_500, costUsd: 0 });
    expect(at('a1', NOW + MIN)).toEqual({ minutes: 1, tokens: 4_000, costUsd: 0 });
  });

  it('takes the median cost of the minutes too', () => {
    const calls = ordered([call('a1', 300, 10, 0.1), call('a1', 200, 10, 0.3), call('a1', 199.5, 10, 0.2)]);
    expect(minuteBaselinesOf({ ...RULE, metric: 'costUsd' }, calls, noRepo)('a1', NOW)).toEqual({ minutes: 2, tokens: 15, costUsd: 0.3 });
  });
});

describe('previewJobSpike (issue #3023, part 31)', () => {
  it('raises one alert on a job far above the usual minute, and clears it when its rate goes back', () => {
    const calls = ordered([
      // The usual minutes: 1,000, 1,000 and 3,000.
      call('base', 300, 1_000), call('base', 301, 1_000), call('base', 302, 3_000),
      // The job: 30,000 tokens in 5 minutes, 6,000 a minute; then 500 a minute, against a baseline that now holds its own minutes.
      call('job', 44, 10_000), call('job', 42, 10_000), call('job', 40, 10_000), call('job', 20, 2_500), call('job', 18, 2_500),
    ]);
    const p = previewJobSpike(RULE, calls, noRepo, range(60));
    expect(p).toMatchObject({ rule: 'spike-job-tokens', kind: 'spike', previewed: true, raised: 1 });
    expect(p.alerts).toEqual([{
      raisedAt: iso(40), clearedAt: iso(20), cleared: 'under', subject: 'job:job', jobId: 'job', threshold: 5, used: 6_000, cap: 5_000, unit: 'tokens',
      text: 'The job used 6,000 tokens a minute in its last 5 minutes: 6.0 times the median minute of the jobs in the 1 days before (1,000 tokens).',
    }]);
  });

  it('passes over a job outside the rule\'s repository', () => {
    const calls = ordered([call('job', 44, 10_000), call('job', 42, 10_000), call('job', 40, 10_000)]);
    const own = { ...RULE, scope: { kind: 'repo', repo: 'owner/a' } } as SpikeAlertRule;
    expect(previewJobSpike(own, calls, () => 'owner/b', range(60)).raised).toBe(0);
    expect(previewJobSpike(own, calls, () => 'owner/a', range(60))).toMatchObject({ raised: 1, alerts: [{ raisedAt: iso(44), repo: 'owner/a', used: 2_000, cap: 2_000 }] });
  });
});
