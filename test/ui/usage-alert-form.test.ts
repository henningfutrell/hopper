// Issue #3023 part 33: the form editor of the usage alert rules in Settings — each rule's fields as a person edits them,
// what an edit makes of the rule, and a new rule of each kind. Pure.
//
// Feature: the usage alert rules as a form
//   Scenario: a new rule of each kind passes the daemon's rule checks, and the choices are the daemon's
//   Scenario: a rule's fields are its own kind's, with the common ones first and its quiet hours last
//   Scenario: an edit makes a new rule, and a value that does not parse makes none
//   Scenario: a check or a per that needs a field adds it, and one that does not takes it away
//   Scenario: the form reads only a JSON list of rules
import { describe, expect, it } from 'vitest';
import { DEFAULT_USAGE_ALERTS, USAGE_ALERT_KINDS, USAGE_ALERT_SEVERITIES, usageAlertRulesProblem, type UsageAlertRule } from '../../src/domain/usage-alerts.ts';
import { RUNAWAY_METRICS, USAGE_ALERT_ACTIONS } from '../../src/domain/usage-alert-runaway.ts';
import { SPIKE_METRICS } from '../../src/domain/usage-alert-spike.ts';
import { DRIFT_CHECKS } from '../../src/domain/usage-alert-drift.ts';
import { PROMPT_CHECKS } from '../../src/domain/usage-alert-prompt.ts';
import { RECONCILE_DIRECTIONS } from '../../src/domain/usage-alert-reconcile.ts';
import { CONTENT_CHECKS } from '../../src/domain/usage-alert-content.ts';
import { FORM_CHOICES, formRules, newRule, ruleFields, withField } from '../../ui/src/model/usage-alert-form.ts';

const rule = (id: string): UsageAlertRule => structuredClone(DEFAULT_USAGE_ALERTS.rules.find((r) => r.id === id)!);
const keys = (r: UsageAlertRule) => ruleFields(r).map((f) => f.key);
const value = (r: UsageAlertRule, key: string) => ruleFields(r).find((f) => f.key === key)?.value;

describe('a new rule of each kind (issue #3023 part 33)', () => {
  it('passes the daemon\'s rule checks, with an id that no other rule has', () => {
    const rules: UsageAlertRule[] = [];
    for (const kind of USAGE_ALERT_KINDS) rules.push(newRule(kind, rules));
    expect(rules.map((r) => r.kind)).toEqual([...USAGE_ALERT_KINDS]);
    expect(usageAlertRulesProblem({ rules })).toBeUndefined();
    expect(newRule('runaway', [rule('runaway-calls'), { ...rule('runaway-calls'), id: 'runaway' }, { ...rule('runaway-calls'), id: 'runaway-2' }]).id).toBe('runaway-3');
    expect(newRule('content', []).on).toBe(false);
  });

  it('offers the daemon\'s own choices', () => {
    expect(FORM_CHOICES).toEqual({
      kinds: [...USAGE_ALERT_KINDS], severities: [...USAGE_ALERT_SEVERITIES], runawayMetrics: [...RUNAWAY_METRICS], actions: [...USAGE_ALERT_ACTIONS],
      spikeMetrics: [...SPIKE_METRICS], driftChecks: [...DRIFT_CHECKS], promptChecks: [...PROMPT_CHECKS], directions: [...RECONCILE_DIRECTIONS], contentChecks: [...CONTENT_CHECKS],
    });
  });
});

describe('a rule\'s fields (issue #3023 part 33)', () => {
  it('lists the common fields, then the kind\'s, then the quiet hours', () => {
    const common = ['id', 'on', 'severity', 'scope', 'cooldownMinutes', 'dailyCap'], quiet = ['quietFrom', 'quietTo', 'quietTimeZone'];
    expect(keys(rule('budget'))).toEqual([...common, 'thresholds', ...quiet]);
    expect(keys(rule('runaway-calls'))).toEqual([...common, 'metric', 'limit', 'windowMinutes', 'action', ...quiet]);
    expect(keys(rule('spike-tokens'))).toEqual([...common, 'per', 'metric', 'windowMinutes', 'baselineDays', 'multiple', 'minimum', ...quiet]);
    expect(keys(rule('drift-policy'))).toEqual([...common, 'check', 'windowMinutes', ...quiet]);
    expect(keys(rule('prompt-bloat'))).toEqual([...common, 'check', 'windowMinutes', 'limit', 'minimum', ...quiet]);
    expect(keys(rule('prompt-size'))).toEqual([...common, 'check', 'windowMinutes', 'limit', 'minimum', 'baselineDays', ...quiet]);
    expect(keys(rule('content-secret'))).toEqual([...common, 'check', ...quiet]);
    expect(keys(rule('content-url'))).toEqual([...common, 'check', 'allowedHosts', ...quiet]);
    // A reconciliation rule looks at every job: it has no scope to choose.
    expect(keys(rule('reconcile-cost'))).toEqual(['id', 'on', 'severity', 'cooldownMinutes', 'dailyCap', 'share', 'minimum', 'days', 'direction', ...quiet]);
  });

  it('shows each value as text, a list joined by commas and a repository only with a repository scope', () => {
    const b = rule('budget');
    expect([value(b, 'on'), value(b, 'severity'), value(b, 'scope'), value(b, 'thresholds'), value(b, 'quietFrom')]).toEqual(['true', 'warning', 'all', '50, 80, 100', '']);
    expect(ruleFields(b).find((f) => f.key === 'severity')).toMatchObject({ kind: 'choice', options: [...USAGE_ALERT_SEVERITIES] });
    const r = { ...b, scope: { kind: 'repo', repo: 'o/a' } } as UsageAlertRule;
    expect(keys(r)).toContain('repo');
    expect(value(r, 'repo')).toBe('o/a');
    expect(value(rule('content-url'), 'allowedHosts')).toBe('github.com, githubusercontent.com');
  });
});

describe('an edit (issue #3023 part 33)', () => {
  it('makes a new rule and leaves the old one as it was', () => {
    const r = rule('runaway-calls');
    expect(withField(r, 'limit', '300')).toMatchObject({ limit: 300 });
    expect(withField(r, 'action', 'park')).toMatchObject({ action: 'park' });
    expect(withField(r, 'on', 'false')).toMatchObject({ on: false });
    expect(withField(r, 'id', 'my-rule')).toMatchObject({ id: 'my-rule' });
    expect(r).toEqual(rule('runaway-calls'));
  });

  it('makes no rule from a number or a list that does not parse', () => {
    const r = rule('budget');
    expect(withField(r, 'dailyCap', '')).toBeUndefined();
    expect(withField(r, 'dailyCap', 'x')).toBeUndefined();
    expect(withField(r, 'thresholds', '50, 90')).toMatchObject({ thresholds: [50, 90] });
    expect(withField(r, 'thresholds', '50, x')).toBeUndefined();
    expect(withField(rule('content-url'), 'allowedHosts', 'github.com, , example.com')).toMatchObject({ allowedHosts: ['github.com', 'example.com'] });
  });

  it('sets the scope and its repository', () => {
    const repo = withField(rule('budget'), 'scope', 'repo')!;
    expect(repo.scope).toEqual({ kind: 'repo', repo: '' });
    expect(withField(repo, 'repo', 'o/a')!.scope).toEqual({ kind: 'repo', repo: 'o/a' });
    expect(withField(repo, 'scope', 'all')!.scope).toEqual({ kind: 'all' });
  });

  it('sets the quiet hours, UTC when no time zone is named, and takes them away when every field is empty', () => {
    const q = withField(rule('budget'), 'quietFrom', '22:00')!;
    expect(q.quietHours).toEqual({ from: '22:00', to: '', timeZone: 'UTC' });
    const full = withField(withField(q, 'quietTo', '07:00')!, 'quietTimeZone', 'Europe/Berlin')!;
    expect(full.quietHours).toEqual({ from: '22:00', to: '07:00', timeZone: 'Europe/Berlin' });
    const none = withField(withField(withField(full, 'quietFrom', '')!, 'quietTo', '')!, 'quietTimeZone', '')!;
    expect('quietHours' in none).toBe(false);
  });

  it('adds the baseline for a check that needs one and takes it away for one that does not', () => {
    const size = withField(rule('prompt-bloat'), 'check', 'size')!;
    expect(size).toMatchObject({ check: 'size', baselineDays: 14 });
    expect('baselineDays' in withField(size, 'check', 'bloat')!).toBe(false);
    expect(withField(rule('prompt-size'), 'check', 'new')).toMatchObject({ baselineDays: 14 });
  });

  it('sets a spike rule per job or for the scope, and allowed hosts only on a url check', () => {
    const job = withField(rule('spike-tokens'), 'per', 'job')!;
    expect(job).toMatchObject({ per: 'job' });
    expect('per' in withField(job, 'per', 'scope')!).toBe(false);
    expect('allowedHosts' in withField(rule('content-url'), 'check', 'secret')!).toBe(false);
  });
});

describe('the form\'s read of the JSON (issue #3023 part 33)', () => {
  it('reads a list of rules of known kinds, and nothing else', () => {
    expect(formRules(JSON.stringify(DEFAULT_USAGE_ALERTS.rules))).toEqual(DEFAULT_USAGE_ALERTS.rules);
    expect(formRules('[]')).toEqual([]);
    for (const text of ['{', '{}', '[1]', '[{"kind":"other"}]', '[null]']) expect(formRules(text)).toBeUndefined();
  });
});
