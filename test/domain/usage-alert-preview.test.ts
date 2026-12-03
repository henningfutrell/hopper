// The "would have fired" preview (issue #3023, part 5): rules replayed over usage numbers with the functions the live rules
// run. A spike rule at each whole minute against its baseline; a runaway rule at each model call of a job in its scope;
// one cause alerts once, the cool-down and the daily cap hold; a budget rule is not previewed. Pure.
import { describe, expect, it } from 'vitest';
import { minuteOf, notPreviewed, previewedPrompt, previewPrompt, previewRunaway, previewSpike, PREVIEW_ALERTS_MAX, PREVIEWED_PROMPT_CHECKS } from '../../src/domain/usage-alert-preview.ts';
import type { PromptAlertRule, Tier } from '../../src/domain/usage-alert-prompt.ts';
import type { RunawayAlertRule } from '../../src/domain/usage-alert-runaway.ts';
import type { SpikeAlertRule, SpikeTotals } from '../../src/domain/usage-alert-spike.ts';
import { DEFAULT_USAGE_ALERTS } from '../../src/domain/usage-alerts.ts';
import type { ReplayCall } from '../../src/domain/usage-events.ts';

const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const MIN = 60_000, DAY = 1440;
const iso = (minutesAgo: number): string => new Date(NOW - minutesAgo * MIN).toISOString();
const range = (minutes: number) => ({ from: iso(minutes), to: iso(0) });

const SPIKE: SpikeAlertRule = { id: 'spike', kind: 'spike', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'tokens', windowMinutes: 60, baselineDays: 3, multiple: 3, minimum: 1000, cooldownMinutes: 0, dailyCap: 20 };
const RUNAWAY: RunawayAlertRule = { id: 'loop', kind: 'runaway', on: true, severity: 'critical', scope: { kind: 'all' }, metric: 'calls', limit: 3, windowMinutes: 10, action: 'notify', cooldownMinutes: 0, dailyCap: 20 };

/** Totals by minute from (minutes ago, tokens) pairs. */
function minutes(pairs: [number, number][]): Map<number, SpikeTotals> {
  const m = new Map<number, SpikeTotals>();
  for (const [ago, tokens] of pairs) {
    const k = minuteOf(NOW - ago * MIN);
    const t = m.get(k) ?? { tokens: 0, costUsd: 0 };
    m.set(k, { tokens: t.tokens + tokens, costUsd: t.costUsd });
  }
  return m;
}

const call = (jobId: string, ago: number, n = 0, counts: Partial<Pick<ReplayCall, 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'promptHash'>> = {}): ReplayCall =>
  ({ jobId, id: `${jobId}-${ago}-${n}`, at: iso(ago), model: 'claude-opus-5-5', tokens: 10, costUsd: 0.01, retries: 0, input: 5, output: 5, cacheRead: 0, cacheWrite: 0, ...counts });

describe('previewSpike (issue #3023, part 5)', () => {
  // The baseline: 1,000 tokens in the hour before 10:00 on each of the 3 days before.
  const baseline: [number, number][] = [1, 2, 3].map((d) => [d * DAY + 30, 1000]);

  it('raises one alert for a spike against the baseline, at the minute the window crosses, and clears it when the window goes back', () => {
    // 4,000 tokens 5 hours ago: the 60-minute windows that hold it are 4 times the baseline of that hour, which holds none: 0.
    const p = previewSpike(SPIKE, minutes([...baseline, [300, 4000]]), range(600));
    expect(p).toMatchObject({ rule: 'spike', kind: 'spike', previewed: true, raised: 1 });
    expect(p.alerts[0]).toMatchObject({ raisedAt: iso(300), subject: 'all', used: 4000, cap: 1000, unit: 'tokens', clearedAt: iso(240), cleared: 'under' });
  });

  it('does not alert under the multiple of the baseline, or under the minimum', () => {
    expect(previewSpike(SPIKE, minutes([...baseline, [5, 2500]]), range(60)).raised).toBe(0);
    expect(previewSpike(SPIKE, minutes([[5, 900]]), range(60)).raised).toBe(0);
  });

  it('holds the daily cap and the cool-down, as the live rule does', () => {
    // Three bursts an hour and a half apart: each its own alert, cleared between.
    const bursts = minutes([[400, 2000], [310, 2000], [220, 2000]]);
    expect(previewSpike(SPIKE, bursts, range(600)).raised).toBe(3);
    expect(previewSpike({ ...SPIKE, dailyCap: 2 }, bursts, range(600)).raised).toBe(2);
    expect(previewSpike({ ...SPIKE, cooldownMinutes: 120 }, bursts, range(600)).raised).toBe(2);
  });

  it('replays a rule turned off as if it were on', () => {
    expect(previewSpike({ ...SPIKE, on: false }, minutes([[5, 4000]]), range(60)).raised).toBe(1);
  });
});

describe('previewRunaway (issue #3023, part 5)', () => {
  it('raises one alert for a job that loops, at the call that reaches the limit, and clears it at a call after the burst', () => {
    const calls = [call('j1', 50), call('j1', 49), call('j1', 48), call('j1', 47), call('j1', 20)];
    const p = previewRunaway(RUNAWAY, calls, () => undefined, range(60));
    expect(p).toMatchObject({ rule: 'loop', kind: 'runaway', previewed: true, raised: 1 });
    expect(p.alerts[0]).toMatchObject({ raisedAt: iso(48), subject: 'job:j1', jobId: 'j1', used: 3, cap: 3, unit: 'calls', clearedAt: iso(20), cleared: 'under' });
  });

  it('counts each job on its own, only the jobs of a repository rule\'s repository, and one step per time', () => {
    const calls = [call('j1', 50), call('j1', 49), call('j2', 50), call('j2', 49), call('j2', 48, 0), call('j2', 48, 1)];
    const repoOf = (id: string): string => (id === 'j1' ? 'owner/a' : 'owner/b');
    expect(previewRunaway(RUNAWAY, calls, repoOf, range(60)).alerts.map((a) => [a.jobId, a.used])).toEqual([['j2', 4]]);
    expect(previewRunaway({ ...RUNAWAY, scope: { kind: 'repo', repo: 'owner/a' } }, calls, repoOf, range(60)).raised).toBe(0);
  });

  it('replays the repeated tool call metric by the calls\' tool hashes (part 20)', () => {
    const loop = (ago: number, toolHash?: string): ReplayCall => ({ ...call('j1', ago), ...(toolHash ? { toolHash } : {}) });
    const calls = [loop(50, 'aaaaaaaaaaaaaaaa'), loop(49, 'bbbbbbbbbbbbbbbb'), loop(48, 'aaaaaaaaaaaaaaaa'), loop(47), loop(46, 'aaaaaaaaaaaaaaaa'), loop(20, 'aaaaaaaaaaaaaaaa')];
    const p = previewRunaway({ ...RUNAWAY, metric: 'repeats' }, calls, () => undefined, range(60));
    expect(p).toMatchObject({ raised: 1 });
    expect(p.alerts[0]).toMatchObject({ raisedAt: iso(46), used: 3, unit: 'calls', clearedAt: iso(20), cleared: 'under' });
  });

  it('replays the calls with no push by the job\'s push times, at each call the newest push before it (part 21)', () => {
    const calls = [call('j1', 50), call('j1', 49), call('j1', 48), call('j1', 47), call('j1', 46), call('j2', 48), call('j2', 47), call('j2', 46)];
    const pushes = (id: string): readonly string[] => (id === 'j1' ? [iso(55), iso(47)] : []);
    const p = previewRunaway({ ...RUNAWAY, metric: 'noPush' }, calls, () => undefined, range(60), pushes);
    // j1 reaches 3 calls after the push of 55 minutes ago at 48, then its push at 47 clears it; j2 never pushes.
    expect(p.alerts.map((a) => [a.jobId, a.raisedAt, a.used, a.clearedAt])).toEqual([['j2', iso(46), 3, undefined], ['j1', iso(48), 3, iso(47)]]);
    expect(previewRunaway({ ...RUNAWAY, metric: 'noPush' }, calls, () => undefined, range(60)).raised).toBe(2);
  });

  it('reads the calls before the range for its first windows, but steps only in the range', () => {
    const calls = [call('j1', 65), call('j1', 64), call('j1', 63), call('j1', 58)];
    expect(previewRunaway(RUNAWAY, calls, () => undefined, range(60)).alerts.map((a) => a.raisedAt)).toEqual([iso(58)]);
  });

  it('lists the newest alerts, at most PREVIEW_ALERTS_MAX, and counts them all', () => {
    const calls = Array.from({ length: 150 }, (_, i) => [call(`j${String(i).padStart(3, '0')}`, 30, 0), call(`j${String(i).padStart(3, '0')}`, 30, 1), call(`j${String(i).padStart(3, '0')}`, 29)]).flat();
    const p = previewRunaway({ ...RUNAWAY, dailyCap: 1000 }, calls, () => undefined, range(60));
    expect(p.raised).toBe(150);
    expect(p.alerts).toHaveLength(PREVIEW_ALERTS_MAX);
  });
});

describe('notPreviewed (issue #3023, part 5)', () => {
  it('says why a budget rule is not previewed', () => {
    const budget = DEFAULT_USAGE_ALERTS.rules.find((r) => r.kind === 'budget')!;
    expect(notPreviewed(budget)).toMatchObject({ rule: 'budget', kind: 'budget', previewed: false, raised: 0, alerts: [] });
    expect(notPreviewed(budget).why).toMatch(/not previewed/);
  });

  it('says why a spike rule per job is not previewed (part 22)', () => {
    const perJob = DEFAULT_USAGE_ALERTS.rules.find((r) => r.id === 'spike-job-tokens')!;
    expect(notPreviewed(perJob)).toMatchObject({ rule: 'spike-job-tokens', kind: 'spike', previewed: false, raised: 0, alerts: [] });
    expect(notPreviewed(perJob).why).toBe('A spike rule per job is not previewed yet: it reads the calls on the days before each window, not only the calls of the range.');
  });
});

describe('previewPrompt (issue #3023, part 12)', () => {
  const BLOAT: PromptAlertRule = { id: 'bloat', kind: 'prompt', on: true, severity: 'warning', scope: { kind: 'all' }, check: 'bloat', windowMinutes: 10, limit: 10, minimum: 1000, cooldownMinutes: 0, dailyCap: 20 };
  const GROWTH: PromptAlertRule = { ...BLOAT, id: 'growth', check: 'growth', limit: 3, minimum: 0 };
  const on = (): boolean => true;

  it('raises a bloat alert at the call whose window crosses the ratio, and clears it when the window no longer holds it', () => {
    const calls = [call('j1', 50, 0, { input: 2000, output: 100 }), call('j1', 30, 0, { input: 100, output: 100 })];
    const p = previewPrompt(BLOAT, calls, () => undefined, on, range(60));
    expect(p).toMatchObject({ rule: 'bloat', kind: 'prompt', previewed: true, raised: 1 });
    expect(p.alerts[0]).toMatchObject({ raisedAt: iso(50), subject: 'job:j1', jobId: 'j1', used: 20, cap: 10, unit: 'ratio', clearedAt: iso(30), cleared: 'under' });
  });

  it('raises a growth alert after the limit of calls in a row with a growing context', () => {
    const calls = [10, 20, 30, 40].map((input, i) => call('j1', 50 - i, 0, { input }));
    const p = previewPrompt(GROWTH, calls, () => undefined, on, range(60));
    expect(p.raised).toBe(1);
    expect(p.alerts[0]).toMatchObject({ raisedAt: iso(48), used: 3, unit: 'calls' });
  });

  it('replays the repeated prompt check by the calls\' prompt hashes (part 23)', () => {
    const REPEAT: PromptAlertRule = { ...BLOAT, id: 'repeat', check: 'repeat', limit: 3, minimum: 0 };
    const sent = (ago: number, promptHash?: string): ReplayCall => call('j1', ago, 0, promptHash ? { promptHash } : {});
    const calls = [sent(50, 'aaaaaaaaaaaaaaaa'), sent(49, 'bbbbbbbbbbbbbbbb'), sent(48, 'aaaaaaaaaaaaaaaa'), sent(47), sent(46, 'aaaaaaaaaaaaaaaa'), sent(20, 'aaaaaaaaaaaaaaaa')];
    expect(previewedPrompt(REPEAT)).toBe(true);
    const p = previewPrompt(REPEAT, calls, () => undefined, on, range(60));
    expect(p).toMatchObject({ rule: 'repeat', previewed: true, raised: 1 });
    expect(p.alerts[0]).toMatchObject({ raisedAt: iso(46), used: 3, unit: 'calls', clearedAt: iso(20), cleared: 'under' });
  });

  it('passes over the jobs whose routing policy turns rogue prompt rules off, and the jobs outside a repository rule\'s repository', () => {
    const calls = [call('j1', 50, 0, { input: 2000, output: 100 }), call('j2', 50, 0, { input: 2000, output: 100 })];
    expect(previewPrompt(BLOAT, calls, () => undefined, (id) => id === 'j2', range(60)).alerts.map((a) => a.jobId)).toEqual(['j2']);
    const repoOf = (id: string): string => (id === 'j1' ? 'owner/a' : 'owner/b');
    expect(previewPrompt({ ...BLOAT, scope: { kind: 'repo', repo: 'owner/a' } }, calls, repoOf, on, range(60)).alerts.map((a) => a.jobId)).toEqual(['j1']);
  });

  it('replays the calls with no push by the job\'s push times, at each call the newest push before it (part 21)', () => {
    const calls = [call('j1', 50), call('j1', 49), call('j1', 48), call('j1', 47), call('j1', 46), call('j2', 48), call('j2', 47), call('j2', 46)];
    const pushes = (id: string): readonly string[] => (id === 'j1' ? [iso(55), iso(47)] : []);
    const p = previewRunaway({ ...RUNAWAY, metric: 'noPush' }, calls, () => undefined, range(60), pushes);
    // j1 reaches 3 calls after the push of 55 minutes ago at 48, then its push at 47 clears it; j2 never pushes.
    expect(p.alerts.map((a) => [a.jobId, a.raisedAt, a.used, a.clearedAt])).toEqual([['j2', iso(46), 3, undefined], ['j1', iso(48), 3, iso(47)]]);
    expect(previewRunaway({ ...RUNAWAY, metric: 'noPush' }, calls, () => undefined, range(60)).raised).toBe(2);
  });

  it('reads the calls before the range for its first windows, but steps only in the range', () => {
    const calls = [call('j1', 65, 0, { input: 2000, output: 100 }), call('j1', 58, 0, { input: 100, output: 100 })];
    // The window at 58 minutes ago holds the call 65 minutes ago: 2,100 fresh input against 200 output.
    expect(previewPrompt(BLOAT, calls, () => undefined, on, range(60)).alerts.map((a) => [a.raisedAt, a.used])).toEqual([[iso(58), 10.5]]);
  });
});

describe('the preview of a reasoning rule (issue #3023, part 16)', () => {
  it('is not previewed yet, with its reason', () => {
    const r = notPreviewed({ id: 'prompt-reasoning', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'reasoning', windowMinutes: 60, baselineDays: 14, limit: 20, minimum: 50_000, cooldownMinutes: 60, dailyCap: 20 });
    expect(r).toMatchObject({ rule: 'prompt-reasoning', previewed: false, raised: 0 });
    expect(r.why).toMatch(/reasoning rule is not previewed/);
  });
});

describe('the preview of a size rule (issue #3023, part 17)', () => {
  it('is not previewed yet, with its reason', () => {
    const r = notPreviewed({ id: 'prompt-size', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'size', windowMinutes: 60, baselineDays: 14, limit: 4, minimum: 400_000, cooldownMinutes: 60, dailyCap: 20 });
    expect(r).toMatchObject({ rule: 'prompt-size', previewed: false, raised: 0 });
    expect(r.why).toMatch(/size rule is not previewed/);
  });
});

describe('the preview of a new model or harness rule (issue #3023, part 18)', () => {
  it('is not previewed yet, with its reason', () => {
    const r = notPreviewed({ id: 'prompt-new', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'new', windowMinutes: 60, baselineDays: 14, limit: 20, minimum: 10_000, cooldownMinutes: 60, dailyCap: 20 });
    expect(r).toMatchObject({ rule: 'prompt-new', previewed: false, raised: 0 });
    expect(r.why).toMatch(/new model or harness rule is not previewed/);
  });
});

describe('the preview of a model above the tier rule (issue #3023, parts 19 and 29)', () => {
  const TIER: PromptAlertRule = { id: 'prompt-tier', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'tier', windowMinutes: 10, limit: 1.5, minimum: 10, cooldownMinutes: 0, dailyCap: 20 };
  const ran = (jobId: string, ago: number, model: string): ReplayCall => ({ ...call(jobId, ago), id: `${jobId}-${ago}-${model}`, model });
  const prices: Record<string, number> = { 'claude-sonnet-5-5': 3, 'claude-opus-5-5': 6, 'claude-haiku-5-5': 1 };
  const on = (): boolean => true;
  const cheap = (jobId: string, window: readonly { model?: string }[]): Tier | undefined =>
    jobId === 'j1' && window.length > 0 ? { model: 'sonnet', input: 3, priceOf: (m) => prices[m] } : undefined;

  it('is previewed (part 29)', () => {
    expect(previewedPrompt(TIER)).toBe(true);
  });

  it('replays the tier check at each model call with the job\'s tier: one alert per model, cleared when the window no longer holds it', () => {
    const calls = [ran('j1', 50, 'claude-sonnet-5-5'), ran('j1', 49, 'claude-opus-5-5'), ran('j1', 48, 'claude-haiku-5-5'), ran('j1', 30, 'claude-sonnet-5-5'), ran('j2', 50, 'claude-opus-5-5')];
    const p = previewPrompt(TIER, calls, () => undefined, on, range(60), cheap);
    expect(p).toMatchObject({ rule: 'prompt-tier', kind: 'prompt', previewed: true, raised: 1 });
    expect(p.alerts[0]).toMatchObject({ jobId: 'j1', raisedAt: iso(49), used: 2, unit: 'ratio', clearedAt: iso(30), cleared: 'under' });
    expect(p.alerts[0]!.text).toBe('The job is routed to the cheap model sonnet, and ran model claude-opus-5-5 for 10 tokens in 10 minutes: 2 times its price per input token.');
  });

  it('raises nothing for a job with no tier, or whose routing policy turns rogue prompt rules off', () => {
    const calls = [ran('j1', 50, 'claude-opus-5-5'), ran('j2', 50, 'claude-opus-5-5')];
    expect(previewPrompt(TIER, calls, () => undefined, (id) => id === 'j2', range(60), cheap).raised).toBe(0);
    expect(previewPrompt(TIER, calls, () => undefined, on, range(60)).raised).toBe(0);
  });

  it('previews only the bloat, growth, repeat (part 23) and tier (part 29) checks of a rogue prompt rule', () => {
    expect(PREVIEWED_PROMPT_CHECKS).toEqual(['bloat', 'growth', 'repeat', 'tier']);
  });
});
