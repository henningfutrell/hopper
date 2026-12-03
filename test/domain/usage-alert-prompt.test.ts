// Usage alerts (issue #3023, part 7): the rogue prompt rule, metadata checks. A rule looks at the model calls of one job in
// a window that ends at the job's last call, and reads only their token counts, never the text of a prompt: `bloat`, the
// fresh input of the window (input and cache writes) is the rule's limit times its output or more (prompt bloat); `growth`,
// the context (input, cache reads and cache writes) grew at each of the job's last calls, the limit of them in a row, with
// no compaction. One alert per job and check; it clears when the window no longer holds it. Pure.
import { describe, expect, it } from 'vitest';
import { newcomers, PROMPT_SIZE_BASELINE_CALLS, promptCrossings, reasoningModels, tierOf, type PromptAlertRule, type PromptCall } from '../../src/domain/usage-alert-prompt.ts';
import { DEFAULT_USAGE_ALERTS, planAlerts, usageAlertRulesProblem, type UsageAlert } from '../../src/domain/usage-alerts.ts';

const rule = (check: PromptAlertRule['check'], o: Partial<PromptAlertRule> = {}): PromptAlertRule => ({
  id: `prompt-${check}`, kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check, windowMinutes: 60,
  limit: check === 'bloat' ? 10 : 3, minimum: 1000, cooldownMinutes: 60, dailyCap: 20, ...o,
});
const job = { id: 'j1', repo: 'owner/a' };
let n = 0;
const call = (o: Partial<PromptCall> = {}): PromptCall => ({ id: `c${++n}`, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, at: `2026-12-02T10:${String(n % 60).padStart(2, '0')}:00.000Z`, readAt: '2026-12-02T11:00:00.000Z', ...o });

describe('the default rogue prompt rules (issue #3023, part 7)', () => {
  it('add two rules that notify: prompt bloat and a context that grows with no compaction', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.map((r) => r.id)).toEqual(['budget', 'runaway-calls', 'runaway-cost', 'runaway-repeats', 'runaway-no-push', 'spike-tokens', 'spike-cost', 'drift-policy', 'drift-unpriced', 'drift-served', 'prompt-bloat', 'prompt-growth', 'prompt-reasoning', 'prompt-size', 'prompt-new', 'prompt-tier', 'reconcile-cost', 'spike-job-tokens', 'prompt-repeat', 'runaway-cache-writes', 'content-secret', 'content-override', 'content-url']);
    expect(DEFAULT_USAGE_ALERTS.rules.slice(10, 12)).toEqual([
      { id: 'prompt-bloat', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'bloat', windowMinutes: 60, limit: 20, minimum: 1_000_000, cooldownMinutes: 60, dailyCap: 20 },
      { id: 'prompt-growth', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'growth', windowMinutes: 60, limit: 30, minimum: 300_000, cooldownMinutes: 60, dailyCap: 20 },
    ]);
  });

  it('refuses a bad window, limit or minimum', () => {
    expect(usageAlertRulesProblem({ rules: [rule('bloat'), rule('growth')] })).toBeUndefined();
    expect(usageAlertRulesProblem({ rules: [rule('bloat', { windowMinutes: 0 })] })).toMatch(/window/);
    expect(usageAlertRulesProblem({ rules: [rule('bloat', { limit: 1 })] })).toMatch(/limit/);
    expect(usageAlertRulesProblem({ rules: [rule('growth', { limit: 1 })] })).toMatch(/limit/);
    expect(usageAlertRulesProblem({ rules: [rule('growth', { limit: 2.5 })] })).toMatch(/limit/);
    expect(usageAlertRulesProblem({ rules: [rule('growth', { limit: 501 })] })).toMatch(/limit/);
    expect(usageAlertRulesProblem({ rules: [rule('growth', { minimum: -1 })] })).toMatch(/minimum/);
  });
});

describe('the prompt bloat check', () => {
  it('crosses when the fresh input is the limit times the output or more, and the minimum at least', () => {
    const calls = [call({ input: 500, cacheWrite: 9_500, cacheRead: 50_000, output: 400 }), call({ input: 100, cacheWrite: 1_900, output: 400 })];
    expect(promptCrossings(rule('bloat'), { job, calls })).toEqual({
      bases: ['prompt-bloat|bloat|job:j1'],
      crossings: [{
        rule: 'prompt-bloat', kind: 'prompt', severity: 'info', check: 'bloat', windowMinutes: 60, subject: 'job:j1', jobId: 'j1', repo: 'owner/a',
        period: '', threshold: 10, used: 15, cap: 10, unit: 'ratio', base: 'prompt-bloat|bloat|job:j1', key: 'prompt-bloat|bloat|job:j1',
        text: 'The job\'s prompts read 15 times the tokens its answers wrote: 12,000 fresh input tokens against 800 output tokens in 60 minutes.',
      }],
    });
  });

  it('does not cross under the limit or under the minimum, nor with no call', () => {
    expect(promptCrossings(rule('bloat'), { job, calls: [call({ input: 5_000, output: 600 })] }).crossings).toEqual([]);
    expect(promptCrossings(rule('bloat', { minimum: 100_000 }), { job, calls: [call({ input: 50_000, output: 10 })] }).crossings).toEqual([]);
    expect(promptCrossings(rule('bloat'), { job, calls: [] })).toEqual({ bases: ['prompt-bloat|bloat|job:j1'], crossings: [] });
  });

  it('counts a window with no output as one output token', () => {
    expect(promptCrossings(rule('bloat'), { job, calls: [call({ input: 2_000 })] }).crossings[0]).toMatchObject({ used: 2000 });
  });
});

describe('the context growth check', () => {
  const ctx = (sizes: number[]): PromptCall[] => sizes.map((s) => call({ input: 10, cacheRead: s - 10 }));

  it('crosses when the context grew at each of the last calls, the limit of them in a row, to the minimum at least', () => {
    const r = promptCrossings(rule('growth'), { job, calls: ctx([5_000, 900, 1_000, 2_000, 3_000]) });
    expect(r.crossings).toEqual([{
      rule: 'prompt-growth', kind: 'prompt', severity: 'info', check: 'growth', windowMinutes: 60, subject: 'job:j1', jobId: 'j1', repo: 'owner/a',
      period: '', threshold: 3, used: 4, cap: 3, unit: 'calls', base: 'prompt-growth|growth|job:j1', key: 'prompt-growth|growth|job:j1',
      text: 'The job\'s context grew at each of its last 4 model calls with no compaction, to 3,000 tokens, in 60 minutes.',
    }]);
  });

  it('does not cross after a compaction, under the minimum, or with too few calls in a row', () => {
    expect(promptCrossings(rule('growth'), { job, calls: ctx([1_000, 2_000, 3_000, 1_500]) }).crossings).toEqual([]);
    expect(promptCrossings(rule('growth', { minimum: 10_000 }), { job, calls: ctx([1_000, 2_000, 3_000]) }).crossings).toEqual([]);
    expect(promptCrossings(rule('growth'), { job, calls: ctx([1_000, 2_000]) }).crossings).toEqual([]);
  });

  it('orders the calls by time, then id', () => {
    const calls = [call({ cacheRead: 3_000, at: '2026-12-02T10:03:00.000Z' }), call({ cacheRead: 1_000, at: '2026-12-02T10:01:00.000Z' }), call({ cacheRead: 2_000, at: '2026-12-02T10:02:00.000Z' })];
    expect(promptCrossings(rule('growth'), { job, calls }).crossings[0]).toMatchObject({ used: 3 });
  });
});

describe('the rogue prompt crossings', () => {
  it('look only at a job in its scope', () => {
    expect(promptCrossings(rule('bloat', { scope: { kind: 'repo', repo: 'owner/b' } }), { job, calls: [call({ input: 50_000 })] })).toEqual({ bases: [], crossings: [] });
  });

  it('raise once while the window holds it, and clear when it no longer does', () => {
    const r = rule('bloat'), now = '2026-12-02T10:00:00.000Z';
    const gate = { now, lastClearedAt: () => undefined, raisedToday: 0 };
    const bloated = promptCrossings(r, { job, calls: [call({ input: 20_000, output: 100 })] });
    expect(planAlerts(r, bloated, [], gate).raise).toHaveLength(1);
    const open: UsageAlert[] = bloated.crossings.map((c) => ({ id: 'a1', ...c, raisedAt: now }));
    expect(planAlerts(r, promptCrossings(r, { job, calls: [call({ input: 40_000, output: 100 })] }), open, gate)).toEqual({ raise: [], clear: [] });
    expect(planAlerts(r, promptCrossings(r, { job, calls: [call({ input: 2_000, output: 1_000 })] }), open, gate)).toEqual({ raise: [], clear: [{ alert: open[0], why: 'under' }] });
  });

  it('keep no text of a prompt: every field is a number, a name of the hopper\'s or the hopper\'s own words', () => {
    const [c] = promptCrossings(rule('bloat'), { job, calls: [call({ input: 20_000, output: 100 })] }).crossings;
    expect(Object.keys(c!).sort()).toEqual(['base', 'cap', 'check', 'jobId', 'key', 'kind', 'period', 'repo', 'rule', 'severity', 'subject', 'text', 'threshold', 'unit', 'used', 'windowMinutes']);
  });
});

// Part 16: the `reasoning` check — reasoning tokens from a model that used none in the baseline (the job's repository, the
// `baselineDays` before the window), such as hidden reasoning after a dependency upgrade. One alert per model and job.
describe('the new reasoning check (issue #3023, part 16)', () => {
  const reasoning = (o: Partial<PromptAlertRule> = {}): PromptAlertRule => rule('reasoning', { limit: 5, minimum: 1_000, baselineDays: 14, ...o });
  const base = 'prompt-reasoning|reasoning|job:j1';
  const none = { calls: 20, reasoningCalls: 0 };

  it('crosses per model that used the minimum of reasoning tokens or more, where its baseline calls used none', () => {
    const calls = [call({ model: 'm-a', output: 2_000, reasoning: 800 }), call({ model: 'm-a', output: 900, reasoning: 400 }), call({ model: 'm-b', output: 100 })];
    const r = promptCrossings(reasoning(), { job, calls, baseline: (m) => (m === 'm-a' ? none : undefined) });
    expect(r).toEqual({
      bases: [base],
      crossings: [{
        rule: 'prompt-reasoning', kind: 'prompt', severity: 'info', check: 'reasoning', model: 'm-a', windowMinutes: 60, baselineDays: 14, baseline: 20,
        subject: 'job:j1', jobId: 'j1', repo: 'owner/a', period: '', threshold: 1_000, used: 1_200, cap: 1_000, unit: 'tokens', base, key: `${base}|m-a`,
        text: 'The job\'s calls of model m-a used 1,200 reasoning tokens in 60 minutes; its 20 calls in the 14 days before used none.',
      }],
    });
  });

  it('does not cross under the minimum, with too few baseline calls, or when the baseline used reasoning too', () => {
    const calls = [call({ model: 'm-a', output: 2_000, reasoning: 1_500 })];
    expect(promptCrossings(reasoning({ minimum: 2_000 }), { job, calls, baseline: () => none }).crossings).toEqual([]);
    expect(promptCrossings(reasoning(), { job, calls, baseline: () => ({ calls: 4, reasoningCalls: 0 }) }).crossings).toEqual([]);
    expect(promptCrossings(reasoning(), { job, calls, baseline: () => ({ calls: 20, reasoningCalls: 1 }) }).crossings).toEqual([]);
    expect(promptCrossings(reasoning(), { job, calls, baseline: () => undefined }).crossings).toEqual([]);
    expect(promptCrossings(reasoning(), { job, calls }).crossings).toEqual([]);
  });

  it('names the models whose baseline it needs: those with reasoning tokens in the window', () => {
    const calls = [call({ model: 'm-a', reasoning: 10 }), call({ model: 'm-b' }), call({ model: 'm-a', reasoning: 5 }), call({ reasoning: 7 })];
    expect(reasoningModels(calls)).toEqual(['m-a']);
  });

  it('refuses a rule with no baseline days or too few baseline calls, and a baseline on another check', () => {
    expect(usageAlertRulesProblem({ rules: [reasoning()] })).toBeUndefined();
    expect(usageAlertRulesProblem({ rules: [reasoning({ baselineDays: undefined })] })).toMatch(/baseline/);
    expect(usageAlertRulesProblem({ rules: [reasoning({ baselineDays: 91 })] })).toMatch(/baseline/);
    expect(usageAlertRulesProblem({ rules: [reasoning({ limit: 2.5 })] })).toMatch(/limit/);
    expect(usageAlertRulesProblem({ rules: [rule('bloat', { baselineDays: 14 })] })).toMatch(/baseline/);
  });

  it('is a default rule that notifies', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.find((r) => r.id === 'prompt-reasoning')).toEqual({
      id: 'prompt-reasoning', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'reasoning', windowMinutes: 60, baselineDays: 14, limit: 20, minimum: 50_000, cooldownMinutes: 60, dailyCap: 20,
    });
  });
});

// Part 17: the `size` check — a prompt far above the usual size: the largest context of a call in the window is `limit`
// times the median context of the calls of the job's repository in the `baselineDays` before, and `minimum` tokens at least.
// One alert per job. A baseline with fewer than PROMPT_SIZE_BASELINE_CALLS calls is no baseline.
describe('the new size check (issue #3023, part 17)', () => {
  const size = (o: Partial<PromptAlertRule> = {}): PromptAlertRule => rule('size', { limit: 4, minimum: 10_000, baselineDays: 14, ...o });
  const base = 'prompt-size|size|job:j1';
  const usual = { calls: PROMPT_SIZE_BASELINE_CALLS, median: 5_000 };

  it('crosses when the largest prompt of the window is the limit times the usual size and the minimum or more', () => {
    const calls = [call({ input: 2_000, cacheRead: 3_000 }), call({ input: 1_000, cacheRead: 20_000, cacheWrite: 1_000 }), call({ input: 4_000 })];
    expect(promptCrossings(size(), { job, calls, usual })).toEqual({
      bases: [base],
      crossings: [{
        rule: 'prompt-size', kind: 'prompt', severity: 'info', check: 'size', windowMinutes: 60, baselineDays: 14, baseline: 5_000,
        subject: 'job:j1', jobId: 'j1', repo: 'owner/a', period: '', threshold: 4, used: 4.4, cap: 4, unit: 'ratio', base, key: base,
        text: 'A prompt of the job read 22,000 tokens in 60 minutes: 4.4 times the median of 5,000 tokens of its repository\'s calls in the 14 days before.',
      }],
    });
  });

  it('does not cross under the limit, under the minimum, or with no baseline or too few baseline calls', () => {
    const calls = [call({ input: 22_000 })];
    expect(promptCrossings(size({ limit: 5 }), { job, calls, usual }).crossings).toEqual([]);
    expect(promptCrossings(size({ minimum: 30_000 }), { job, calls, usual }).crossings).toEqual([]);
    expect(promptCrossings(size(), { job, calls, usual: { calls: PROMPT_SIZE_BASELINE_CALLS - 1, median: 5_000 } }).crossings).toEqual([]);
    expect(promptCrossings(size(), { job, calls, usual: { calls: 50, median: 0 } }).crossings).toEqual([]);
    expect(promptCrossings(size(), { job, calls }).crossings).toEqual([]);
    expect(promptCrossings(size(), { job, calls: [], usual })).toEqual({ bases: [base], crossings: [] });
  });

  it('refuses a rule with no baseline days or a limit of 1 or less, and takes a baseline on size and reasoning only', () => {
    expect(usageAlertRulesProblem({ rules: [size()] })).toBeUndefined();
    expect(usageAlertRulesProblem({ rules: [size({ baselineDays: undefined })] })).toMatch(/baseline/);
    expect(usageAlertRulesProblem({ rules: [size({ limit: 1 })] })).toMatch(/limit/);
    expect(usageAlertRulesProblem({ rules: [rule('growth', { baselineDays: 14 })] })).toMatch(/baseline/);
  });

  it('is a default rule that notifies', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.find((r) => r.id === 'prompt-size')).toEqual({
      id: 'prompt-size', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'size', windowMinutes: 60, baselineDays: 14, limit: 4, minimum: 400_000, cooldownMinutes: 60, dailyCap: 20,
    });
  });
});

// Part 18: the `new` check — a sudden new model or harness for a scope: a model or harness of the window's calls that no
// call of the job's repository used in the `baselineDays` before, where that baseline holds `limit` calls at least, and
// whose calls in the window used `minimum` tokens at least. One alert per model or harness and job.
describe('the new model or harness check (issue #3023, part 18)', () => {
  const fresh = (o: Partial<PromptAlertRule> = {}): PromptAlertRule => rule('new', { limit: 20, minimum: 1_000, baselineDays: 14, ...o });
  const base = 'prompt-new|new|job:j1';
  const seen = { calls: 40, models: new Set(['m-old']), harnesses: new Set(['claude-code']) };

  it('names the models and harnesses of the window whose baseline it reads', () => {
    expect(newcomers([call({ model: 'm-a', harness: 'h-a' }), call({ model: 'm-a', harness: 'h-a' }), call({ model: 'm-b' })])).toEqual({ models: ['m-a', 'm-b'], harnesses: ['h-a'] });
  });

  it('crosses once per model or harness the baseline never used, with its tokens in the window', () => {
    const calls = [
      call({ model: 'm-old', harness: 'claude-code', input: 5_000 }),
      call({ model: 'm-new', harness: 'h-new', input: 600, output: 200, cacheRead: 300 }),
      call({ model: 'm-new', harness: 'h-new', input: 100 }),
    ];
    const common = {
      rule: 'prompt-new', kind: 'prompt', severity: 'info', check: 'new', windowMinutes: 60, baselineDays: 14, baseline: 40,
      subject: 'job:j1', jobId: 'j1', repo: 'owner/a', period: '', threshold: 1_000, cap: 1_000, unit: 'tokens', base,
    };
    expect(promptCrossings(fresh(), { job, calls, seen })).toEqual({
      bases: [base],
      crossings: [
        { ...common, harness: 'h-new', used: 1_200, key: `${base}|harness:h-new`,
          text: 'The job ran harness h-new for 1,200 tokens in 60 minutes; the 40 calls of its repository\'s jobs in the 14 days before never used it.' },
        { ...common, model: 'm-new', used: 1_200, key: `${base}|model:m-new`,
          text: 'The job ran model m-new for 1,200 tokens in 60 minutes; the 40 calls of its repository\'s jobs in the 14 days before never used it.' },
      ],
    });
  });

  it('does not cross under the minimum, with too few baseline calls, with no baseline, or for a model the baseline used', () => {
    const calls = [call({ model: 'm-new', harness: 'claude-code', input: 5_000 })];
    expect(promptCrossings(fresh(), { job, calls, seen }).crossings).toHaveLength(1);
    expect(promptCrossings(fresh({ minimum: 6_000 }), { job, calls, seen }).crossings).toEqual([]);
    expect(promptCrossings(fresh({ limit: 41 }), { job, calls, seen }).crossings).toEqual([]);
    expect(promptCrossings(fresh(), { job, calls }).crossings).toEqual([]);
    expect(promptCrossings(fresh(), { job, calls, seen: { ...seen, models: new Set(['m-new']) } }).crossings).toEqual([]);
    expect(promptCrossings(fresh(), { job, calls: [], seen })).toEqual({ bases: [base], crossings: [] });
  });

  it('says every job when the job has no repository', () => {
    const [c] = promptCrossings(fresh(), { job: { id: 'j1' }, calls: [call({ model: 'm-new', input: 5_000 })], seen }).crossings;
    expect(c!.text).toBe('The job ran model m-new for 5,000 tokens in 60 minutes; the 40 calls of every job in the 14 days before never used it.');
  });

  it('refuses a rule with no baseline days or a limit under 2 calls', () => {
    expect(usageAlertRulesProblem({ rules: [fresh()] })).toBeUndefined();
    expect(usageAlertRulesProblem({ rules: [fresh({ baselineDays: undefined })] })).toMatch(/baseline/);
    expect(usageAlertRulesProblem({ rules: [fresh({ limit: 1 })] })).toMatch(/limit/);
    expect(usageAlertRulesProblem({ rules: [fresh({ limit: 2.5 })] })).toMatch(/limit/);
  });

  it('is a default rule that notifies', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.find((r) => r.id === 'prompt-new')).toEqual({
      id: 'prompt-new', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'new', windowMinutes: 60, baselineDays: 14, limit: 20, minimum: 10_000, cooldownMinutes: 60, dailyCap: 20,
    });
  });
});

// Part 19: the `tier` check — a model above the work class's tier (an expensive model on a simple job): the job's model
// route chose the cheap model, and a model of the window that does not serve it costs `limit` times its input price or
// more, for `minimum` tokens at least. One alert per model and job. The tier's price: the price of a window call's model
// that serves the cheap model, else the highest price of a priced model that serves it.
describe('the model above the tier check (issue #3023, part 19)', () => {
  const tier = (o: Partial<PromptAlertRule> = {}): PromptAlertRule => rule('tier', { limit: 1.5, minimum: 1_000, ...o });
  const base = 'prompt-tier|tier|job:j1';
  const INPUT: Record<string, number> = { 'claude-sonnet-5-5': 2, 'claude-sonnet-4-6': 3, 'claude-opus-5-5': 4, 'claude-fable-5-2': 8, 'claude-haiku-5-5': 0.1 };
  const pricing = { priceOf: (m: string) => INPUT[m], models: Object.keys(INPUT) };
  const cheap = { choice: 'cheap' as const, model: 'sonnet' };

  it('takes the tier price from a window call that serves the cheap model, else the highest priced model that serves it', () => {
    expect(tierOf(cheap, [call({ model: 'claude-sonnet-5-5' }), call({ model: 'claude-opus-5-5' })], pricing)).toMatchObject({ model: 'sonnet', input: 2 });
    expect(tierOf(cheap, [call({ model: 'claude-opus-5-5' })], pricing)).toMatchObject({ model: 'sonnet', input: 3 });
    expect(tierOf({ choice: 'cheap', model: 'claude-opus-5-5' }, [], pricing)).toMatchObject({ model: 'claude-opus-5-5', input: 4 });
  });

  it('has no tier for a strong route, no route, the agent\'s default model, or a model with no price', () => {
    expect(tierOf({ choice: 'strong', model: 'sonnet' }, [], pricing)).toBeUndefined();
    expect(tierOf(undefined, [], pricing)).toBeUndefined();
    expect(tierOf({ choice: 'cheap', model: '' }, [], pricing)).toBeUndefined();
    expect(tierOf({ choice: 'cheap', model: 'm-x' }, [], pricing)).toBeUndefined();
  });

  it('crosses once per model above the tier, with its price multiple and tokens', () => {
    const calls = [
      call({ model: 'claude-sonnet-5-5', input: 50_000 }),
      call({ model: 'claude-haiku-5-5', input: 50_000 }),
      call({ model: 'claude-opus-5-5', input: 600, output: 200, cacheRead: 300 }),
      call({ model: 'claude-opus-5-5', input: 100 }),
      call({ model: 'claude-fable-5-2', input: 2_000 }),
      call({ model: 'claude-code:default', input: 2_000 }),
    ];
    const t = tierOf(cheap, calls, pricing)!;
    const common = {
      rule: 'prompt-tier', kind: 'prompt', severity: 'info', check: 'tier', routedModel: 'sonnet', windowMinutes: 60,
      subject: 'job:j1', jobId: 'j1', repo: 'owner/a', period: '', threshold: 1.5, cap: 1.5, unit: 'ratio', base,
    };
    expect(promptCrossings(tier(), { job, calls, tier: t })).toEqual({
      bases: [base],
      crossings: [
        { ...common, model: 'claude-opus-5-5', used: 2, key: `${base}|claude-opus-5-5`,
          text: 'The job is routed to the cheap model sonnet, and ran model claude-opus-5-5 for 1,200 tokens in 60 minutes: 2 times its price per input token.' },
        { ...common, model: 'claude-fable-5-2', used: 4, key: `${base}|claude-fable-5-2`,
          text: 'The job is routed to the cheap model sonnet, and ran model claude-fable-5-2 for 2,000 tokens in 60 minutes: 4 times its price per input token.' },
      ],
    });
  });

  it('does not cross under the limit, under the minimum, or with no tier', () => {
    const calls = [call({ model: 'claude-sonnet-5-5' }), call({ model: 'claude-opus-5-5', input: 5_000 })];
    const t = tierOf(cheap, calls, pricing)!;
    expect(promptCrossings(tier(), { job, calls, tier: t }).crossings).toHaveLength(1);
    expect(promptCrossings(tier({ limit: 2.5 }), { job, calls, tier: t }).crossings).toEqual([]);
    expect(promptCrossings(tier({ minimum: 6_000 }), { job, calls, tier: t }).crossings).toEqual([]);
    expect(promptCrossings(tier(), { job, calls })).toEqual({ bases: [base], crossings: [] });
  });

  it('refuses a rule whose limit is not a multiple of more than 1, or with baseline days', () => {
    expect(usageAlertRulesProblem({ rules: [tier()] })).toBeUndefined();
    expect(usageAlertRulesProblem({ rules: [tier({ limit: 1 })] })).toMatch(/limit/);
    expect(usageAlertRulesProblem({ rules: [tier({ baselineDays: 14 })] })).toMatch(/baseline/);
  });

  it('is a default rule that notifies', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.find((r) => r.id === 'prompt-tier')).toEqual({
      id: 'prompt-tier', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'tier', windowMinutes: 60, limit: 1.5, minimum: 100_000, cooldownMinutes: 60, dailyCap: 20,
    });
  });
});
