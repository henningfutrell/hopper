// Issue #3023 part 4: the usage alerts in the UI — Needs you's Alerts row (the open alerts no person acknowledged or
// snoozed, the critical ones first and high), an alert's state in words, the read of the job view, the rules table's parts and search (issue #3501),
// and the rules in Settings, one line each and as JSON with what a save sends. Pure.
import { describe, expect, it } from 'vitest';
import type { UsageAlert, UsageAlertRule } from '../../src/domain/usage-alerts.ts';
import { DEFAULT_USAGE_ALERTS } from '../../src/domain/usage-alerts.ts';
import { needsYouRows, type NeedsYouCounts } from '../../ui/src/model/needs-you.ts';
import {
  alertActions, alertLines, alertState, jobAlertsPath, openAlertLines, ruleLine, rulesBody, rulesText, previewBody, previewLines, OPEN_ALERTS_PATH, ruleParts, searchRules,
} from '../../ui/src/model/usage-alerts.ts';

const NOW = Date.parse('2026-12-02T12:00:00Z');
const alert = (id: string, extra: Partial<UsageAlert> = {}): UsageAlert => ({
  id, rule: 'runaway-calls', kind: 'runaway', severity: 'warning', metric: 'calls', windowMinutes: 10, action: 'notify', subject: 'job:j1', jobId: 'j1', repo: 'o/a',
  period: '', threshold: 200, used: 240, cap: 200, unit: 'calls', base: 'b', key: `k${id}`, text: 'The job made 240 model calls in 10 minutes.', raisedAt: '2026-12-02T11:30:00.000Z', ...extra,
});

describe('Needs you\'s Alerts row (issue #3023 part 4)', () => {
  it('lists the open alerts no person acknowledged or snoozed, the critical ones first, each with its rule and when it was raised', () => {
    const alerts = [
      alert('a1'),
      alert('a2', { severity: 'critical', rule: 'spike-cost', kind: 'spike', subject: 'all', jobId: undefined, text: 'The jobs spent $40.00 in 60 minutes.', raisedAt: '2026-12-02T11:00:00.000Z' }),
      alert('a3', { acknowledgedAt: '2026-12-02T11:40:00.000Z', acknowledgedBy: 'ada' }),
      alert('a4', { snoozedUntil: '2026-12-02T13:00:00.000Z' }),
      alert('a5', { clearedAt: '2026-12-02T11:50:00.000Z', cleared: 'under' }),
      alert('a6', { snoozedUntil: '2026-12-02T11:00:00.000Z', severity: 'info', text: 'Snooze ended.' }),
    ];
    const lines = openAlertLines({ alerts }, NOW);
    expect(lines).toEqual([
      'Critical: The jobs spent $40.00 in 60 minutes. Rule spike-cost, raised 2026-12-02 11:00 UTC.',
      'Warning: The job made 240 model calls in 10 minutes. Rule runaway-calls, raised 2026-12-02 11:30 UTC.',
      'Info: Snooze ended. Rule runaway-calls, raised 2026-12-02 11:30 UTC.',
    ]);
    expect(openAlertLines(undefined, NOW)).toEqual([]);
    expect(openAlertLines({ alerts: 'x' } as never, NOW)).toEqual([]);
    const none = { n: 0, high: 0 };
    const counts: NeedsYouCounts = { intake: 0, access: 0, plans: 0, signedOut: [], notReady: [], gaveUp: [], checksUnread: [], stuckLanding: [], tagged: 0, sorting: 0,
      usageAlerts: lines, usageAlertsHigh: 1, sections: { questions: none, proposals: none, research: none, logins: none, failures: none, parked: none } };
    const rows = needsYouRows(counts);
    const row = rows.find((r) => r.kind === 'alerts')!;
    expect(row).toMatchObject({ label: 'Alerts', href: '#usage/financials', n: 3, high: 1, details: lines });
    expect(rows.findIndex((r) => r.kind === 'alerts')).toBe(rows.findIndex((r) => r.kind === 'budgets') + 1);
    expect(needsYouRows({ ...counts, usageAlerts: undefined, usageAlertsHigh: undefined }).find((r) => r.kind === 'alerts')).toMatchObject({ n: 0, high: 0 });
  });

  it('reads the open alerts for Needs you, a job\'s alerts for its job view, and the newest for the Financials view', () => {
    expect(OPEN_ALERTS_PATH).toBe('/api/usage/alerts?state=open');
    expect(jobAlertsPath('j 1')).toBe('/api/usage/alerts?state=all&job=j+1&limit=50');
  });
});

describe('an alert in a list (issue #3023 part 4)', () => {
  it('says its state: open, acknowledged, snoozed or cleared and why', () => {
    expect(alertState(alert('a'), NOW)).toBe('Open since 2026-12-02 11:30 UTC');
    expect(alertState(alert('a', { acknowledgedAt: '2026-12-02T11:40:00.000Z', acknowledgedBy: 'ada' }), NOW)).toBe('Open since 2026-12-02 11:30 UTC · acknowledged by ada');
    expect(alertState(alert('a', { snoozedUntil: '2026-12-02T13:00:00.000Z' }), NOW)).toBe('Open since 2026-12-02 11:30 UTC · snoozed until 2026-12-02 13:00 UTC');
    expect(alertState(alert('a', { snoozedUntil: '2026-12-02T11:00:00.000Z' }), NOW)).toBe('Open since 2026-12-02 11:30 UTC');
    expect(alertState(alert('a', { clearedAt: '2026-12-02T11:50:00.000Z', cleared: 'under' }), NOW)).toBe('Cleared 2026-12-02 11:50 UTC: the numbers went back under the rule');
    expect(alertState(alert('a', { clearedAt: '2026-12-02T11:50:00.000Z', cleared: 'superseded' }), NOW)).toBe('Cleared 2026-12-02 11:50 UTC: a higher threshold took its place');
    expect(alertState(alert('a', { clearedAt: '2026-12-02T11:50:00.000Z', cleared: 'off' }), NOW)).toBe('Cleared 2026-12-02 11:50 UTC: its rule is off or gone');
  });

  it('offers acknowledge and snooze only while it is open, and acknowledge only once', () => {
    expect(alertActions(alert('a'), NOW)).toEqual({ acknowledge: true, snooze: true });
    expect(alertActions(alert('a', { acknowledgedAt: 'x', acknowledgedBy: 'ada' }), NOW)).toEqual({ acknowledge: false, snooze: true });
    expect(alertActions(alert('a', { snoozedUntil: '2026-12-02T13:00:00.000Z' }), NOW)).toEqual({ acknowledge: true, snooze: false });
    expect(alertActions(alert('a', { clearedAt: 'x', cleared: 'under' }), NOW)).toEqual({ acknowledge: false, snooze: false });
  });

  it('lists the open ones first, then the newest', () => {
    const list = alertLines([alert('old', { raisedAt: '2026-12-01T00:00:00.000Z' }), alert('gone', { clearedAt: 'x', cleared: 'under', raisedAt: '2026-12-02T11:59:00.000Z' }), alert('new')]);
    expect(list.map((a) => a.id)).toEqual(['new', 'old', 'gone']);
  });
});

describe('the usage alert rules in Settings (issue #3023 part 4)', () => {
  it('says each default rule in one line', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.map(ruleLine)).toEqual([
      'budget · on · warning · every job · at 50, 80, 100% of each token budget · cool-down 60 min · at most 20 a day',
      'runaway-calls · on · warning · every job · 200 model calls in 10 min of one job · notify · cool-down 60 min · at most 20 a day',
      'runaway-cost · on · warning · every job · $25.00 in 10 min of one job · notify · cool-down 60 min · at most 20 a day',
      'runaway-repeats · on · warning · every job · 10 times the same tool call in 10 min of one job · notify · cool-down 60 min · at most 20 a day',
      'runaway-no-push · on · info · every job · 150 model calls with no push in 60 min of one job · notify · cool-down 60 min · at most 20 a day',
      'spike-tokens · on · warning · every job · 3× the median of the same 60 min over 14 days, 2,000,000 tokens at least · cool-down 60 min · at most 20 a day',
      'spike-cost · on · warning · every job · 3× the median of the same 60 min over 14 days, $10.00 at least · cool-down 60 min · at most 20 a day',
      'drift-policy · on · warning · every job · a model the routing policy does not allow, in 60 min of one job · cool-down 60 min · at most 20 a day',
      'drift-unpriced · on · info · every job · a model with no price, in 60 min of one job · cool-down 60 min · at most 20 a day',
      'drift-served · on · info · every job · a served model other than the one asked for, in 60 min of one job · cool-down 60 min · at most 20 a day',
      'prompt-bloat · on · info · every job · fresh input 20× the output or more, 1,000,000 tokens at least, in 60 min of one job · cool-down 60 min · at most 20 a day',
      'prompt-growth · on · info · every job · a context that grew at 30 model calls in a row, to 300,000 tokens at least, in 60 min of one job · cool-down 60 min · at most 20 a day',
      'prompt-reasoning · on · info · every job · 50,000 reasoning tokens or more from a model whose 20 calls or more in the 14 days before used none, in 60 min of one job · cool-down 60 min · at most 20 a day',
      'prompt-size · on · info · every job · a prompt 4× the median of the repository\'s calls in the 14 days before or more, 400,000 tokens at least, in 60 min of one job · cool-down 60 min · at most 20 a day',
      'prompt-new · on · info · every job · a model or harness that none of the repository\'s 20 calls or more in the 14 days before used, 10,000 tokens at least, in 60 min of one job · cool-down 60 min · at most 20 a day',
      'prompt-tier · on · info · every job · a model 1.5× the cheap model\'s input price or more on a job routed to it, 100,000 tokens at least, in 60 min of one job · cool-down 60 min · at most 20 a day',
      'reconcile-cost · on · info · every usage-based account · the token ledger over the Analytics API\'s daily report by more than 10% and $1.00, on each of 7 days · cool-down 60 min · at most 20 a day',
      'spike-job-tokens · on · info · every job · 5× the median minute of the repository\'s jobs over 14 days, 1,000,000 tokens a minute at least, in 5 min of one job · cool-down 60 min · at most 20 a day',
      'prompt-repeat · on · info · every job · the same prompt 5 times or more, 10,000 tokens at least, in 60 min of one job · cool-down 60 min · at most 20 a day',
      'runaway-cache-writes · on · info · every job · 3,000,000 tokens written to the cache in 30 min of one job · notify · cool-down 60 min · at most 20 a day',
      'content-secret · off · warning · every job · a prompt that holds a secret or a key, checked in memory, never kept · cool-down 60 min · at most 20 a day',
      'content-override · off · warning · every job · a prompt that tells the agent to ignore its rules, checked in memory, never kept · cool-down 60 min · at most 20 a day',
      'content-url · off · info · every job · a prompt with a URL to a host other than github.com, githubusercontent.com, checked in memory, never kept · cool-down 60 min · at most 20 a day',
    ]);
    const parked: UsageAlertRule = { id: 'loop', kind: 'runaway', on: false, severity: 'critical', scope: { kind: 'repo', repo: 'o/a' }, metric: 'retries', limit: 5, windowMinutes: 30, action: 'park', cooldownMinutes: 0, dailyCap: 1 };
    expect(ruleLine(parked)).toBe('loop · off · critical · repository o/a · 5 retries in 30 min of one job · park · cool-down 0 min · at most 1 a day');
    expect(ruleLine({ ...parked, quietHours: { from: '22:00', to: '07:00', timeZone: 'Europe/Berlin' } })).toBe('loop · off · critical · repository o/a · 5 retries in 30 min of one job · park · cool-down 0 min · at most 1 a day · quiet 22:00 to 07:00 Europe/Berlin');
  });

  it('edits the rules as JSON, and sends them only when they changed', () => {
    const rules = DEFAULT_USAGE_ALERTS.rules;
    const text = rulesText(rules);
    expect(JSON.parse(text)).toEqual(rules);
    expect(rulesBody(text, rules)).toEqual({ ok: true, body: undefined });
    expect(rulesBody('[]', rules)).toEqual({ ok: true, body: { rules: [] } });
    expect(rulesBody('[', rules)).toEqual({ ok: false, error: 'Rules: not JSON' });
    expect(rulesBody('{"rules":[]}', rules)).toEqual({ ok: false, error: 'Rules: a JSON list of rules' });
  });
});

describe('the preview in words (issue #3023 part 5)', () => {
  const p = { from: '2026-11-25T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z', truncated: false, rules: [] };
  it('sends the list as it is, saved or not, and refuses what is not a list', () => {
    expect(previewBody('[]')).toEqual({ ok: true, body: { rules: [] } });
    expect(previewBody('{}')).toEqual({ ok: false, error: 'Rules: a JSON list of rules' });
  });

  it('says what a rule would have raised, its newest alerts, or why it is not previewed', () => {
    const alert = (h: number) => ({ raisedAt: `2026-12-01T0${h}:00:00.000Z`, subject: 'all', threshold: 3, used: 9, cap: 3, unit: 'tokens' as const, text: `Spike ${h}.` });
    expect(previewLines(p, { rule: 's', kind: 'spike', previewed: true, raised: 4, alerts: [alert(4), alert(3), alert(2), alert(1)] })).toEqual({
      head: 's: would have raised 4 alerts in the last 7 days.', alerts: ['2026-12-01 04:00 UTC: Spike 4.', '2026-12-01 03:00 UTC: Spike 3.', '2026-12-01 02:00 UTC: Spike 2.'],
    });
    expect(previewLines(p, { rule: 'r', kind: 'runaway', previewed: true, raised: 0, alerts: [] }).head).toBe('r: would have raised no alert in the last 7 days.');
    expect(previewLines(p, { rule: 'b', kind: 'budget', previewed: false, why: 'Not replayed.', raised: 0, alerts: [] })).toEqual({ head: 'b: Not replayed.', alerts: [] });
  });
});

describe('the rules table (issue #3501)', () => {
  it('splits a rule into its scope, its condition and its limits, and finds rules by a search', () => {
    const rules = DEFAULT_USAGE_ALERTS.rules;
    expect(ruleParts(rules[0]!)).toEqual({ scope: 'every job', condition: 'at 50, 80, 100% of each token budget', limits: 'cool-down 60 min · at most 20 a day' });
    expect(searchRules(rules, '').map((x) => x.at)).toEqual(rules.map((_, i) => i));
    expect(searchRules(rules, 'RUNAWAY calls').map((x) => x.rule.id)).toContain('runaway-calls');
    expect(searchRules(rules, 'no-such-word')).toEqual([]);
  });
});
