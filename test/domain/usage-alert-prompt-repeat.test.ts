// Usage alerts (issue #3023, part 23): the rogue prompt rule's `repeat` check, the same prompt hash repeated. The rule looks
// at the model calls of one job in its window and counts the most calls that answer one prompt, by the prompt hash the
// session log gives the first call after each prompt — never the prompt's text. One alert per job; it clears when the
// window no longer holds the repeats. Pure.
import { describe, expect, it } from 'vitest';
import { promptCrossings, type PromptAlertRule, type PromptCall } from '../../src/domain/usage-alert-prompt.ts';
import { DEFAULT_USAGE_ALERTS, planAlerts, usageAlertRulesProblem, type UsageAlert } from '../../src/domain/usage-alerts.ts';

const RULE: PromptAlertRule = { id: 'prompt-repeat', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'repeat', windowMinutes: 60, limit: 3, minimum: 1000, cooldownMinutes: 60, dailyCap: 20 };
const job = { id: 'j1', repo: 'owner/a' };
const A = 'aaaaaaaaaaaaaaaa', B = 'bbbbbbbbbbbbbbbb';
let n = 0;
const call = (promptHash?: string, tokens = 500): PromptCall => ({
  id: `c${++n}`, input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, at: `2026-12-02T10:${String(n % 60).padStart(2, '0')}:00.000Z`, readAt: '2026-12-02T11:00:00.000Z',
  ...(promptHash ? { promptHash } : {}),
});

describe('the default repeated prompt rule (issue #3023, part 23)', () => {
  it('the same prompt 5 times in 60 minutes, 10,000 tokens at least, info, notify only', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.find((r) => r.id === 'prompt-repeat')).toEqual({ id: 'prompt-repeat', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'repeat', windowMinutes: 60, limit: 5, minimum: 10_000, cooldownMinutes: 60, dailyCap: 20 });
  });

  it('refuses a limit that is not a whole number of calls from 2 to 500, and a baseline', () => {
    expect(usageAlertRulesProblem({ rules: [RULE] })).toBeUndefined();
    for (const limit of [1, 2.5, 501]) expect(usageAlertRulesProblem({ rules: [{ ...RULE, limit }] })).toMatch(/repeat limit is a whole number of calls from 2 to 500/);
    expect(usageAlertRulesProblem({ rules: [{ ...RULE, baselineDays: 14 }] })).toMatch(/baseline/);
  });
});

describe('the repeated prompt check', () => {
  it('crosses when one prompt hash answers the limit of calls or more, with the minimum of tokens at least', () => {
    const calls = [call(A), call(B), call(), call(A), call(A)];
    expect(promptCrossings(RULE, { job, calls })).toEqual({
      bases: ['prompt-repeat|repeat|job:j1'],
      crossings: [{
        rule: 'prompt-repeat', kind: 'prompt', severity: 'info', check: 'repeat', windowMinutes: 60, subject: 'job:j1', jobId: 'j1', repo: 'owner/a',
        period: '', threshold: 3, used: 3, cap: 3, unit: 'calls', base: 'prompt-repeat|repeat|job:j1', key: 'prompt-repeat|repeat|job:j1',
        text: 'The job was sent the same prompt 3 times in 60 minutes, and its answers to it used 1,500 tokens.',
      }],
    });
  });

  it('does not cross under the limit, under the minimum, nor for calls with no prompt hash', () => {
    expect(promptCrossings(RULE, { job, calls: [call(A), call(B), call(A)] }).crossings).toEqual([]);
    expect(promptCrossings(RULE, { job, calls: [call(A, 100), call(A, 100), call(A, 100)] }).crossings).toEqual([]);
    expect(promptCrossings(RULE, { job, calls: [call(), call(), call(), call()] }).crossings).toEqual([]);
    expect(promptCrossings({ ...RULE, scope: { kind: 'repo', repo: 'owner/b' } }, { job, calls: [call(A), call(A), call(A)] })).toEqual({ bases: [], crossings: [] });
  });

  it('raises one alert while the repeats last, and clears it when the window no longer holds them', () => {
    const now = '2026-12-02T10:00:00.000Z', gate = { now, lastClearedAt: () => undefined, raisedToday: 0 };
    const repeated = promptCrossings(RULE, { job, calls: [call(A), call(A), call(A)] });
    expect(planAlerts(RULE, repeated, [], gate).raise).toHaveLength(1);
    const open: UsageAlert[] = repeated.crossings.map((c) => ({ id: 'a1', ...c, raisedAt: now }));
    expect(planAlerts(RULE, promptCrossings(RULE, { job, calls: [call(A), call(A), call(A), call(A)] }), open, gate)).toEqual({ raise: [], clear: [] });
    expect(planAlerts(RULE, promptCrossings(RULE, { job, calls: [call(A), call(B)] }), open, gate)).toEqual({ raise: [], clear: [{ alert: open[0], why: 'under' }] });
  });
});
