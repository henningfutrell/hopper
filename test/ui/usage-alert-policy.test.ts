// Issue #3023 part 26: the org layer of the usage alert rules in Settings, in words — each rule that applies with its
// layer, an override in one line, and what a save of the org rules and a grant of an override send.
import { describe, expect, it } from 'vitest';
import { DEFAULT_USAGE_ALERTS, type UsageAlertRule } from '../../src/domain/usage-alerts.ts';
import type { EffectiveAlertRule, UsageAlertOverride } from '../../src/domain/usage-alert-policy.ts';
// Browser code, type-checked by ui/tsconfig.json: imported by path.
import {
  EMPTY_ALERT_OVERRIDE, alertOverrideBody, alertOverrideLine, effectiveLine, orgPolicyBody,
} from '../../ui/src/model/usage-alert-policy.ts';

const budget = DEFAULT_USAGE_ALERTS.rules[0]!;
const org: UsageAlertRule = { ...budget, id: 'org-budget' };
const runaway = DEFAULT_USAGE_ALERTS.rules.find((r) => r.kind === 'runaway')!;
const now = new Date('2026-12-03T12:00:00.000Z');

describe('the usage alert policy in Settings (issue #3023 part 26)', () => {
  it('names each rule that applies with its layer, and what the layers did to it', () => {
    const lines = ([
      { layer: 'org', rule: org },
      { layer: 'org', rule: { ...org, id: 'org-off', on: false }, override: 'trial' },
      { layer: 'user', rule: { ...runaway, action: 'notify' }, actionCapped: 'park' },
      { layer: 'user', rule: org, shadowed: true },
    ] as EffectiveAlertRule[]).map(effectiveLine);
    expect(lines[0]).toMatch(/^Org · org-budget · on · warning/);
    expect(lines[1]).toMatch(/^Org · org-off · off .* · turned off for you by override trial$/);
    expect(lines[2]).toMatch(/^Yours · .* · park is not an action the org allows: notifies only$/);
    expect(lines[3]).toMatch(/^Yours · org-budget .* · shadowed by the org rule of the same id: does not apply$/);
  });

  it('says an override in one line: the rule, the user, until when, why and who granted it', () => {
    const o: UsageAlertOverride = { name: 'trial', rule: 'org-budget', user: 'u2', reason: 'a trial week', expires: '2026-12-10T00:00:00.000Z', by: 'ada', at: '2026-12-03T00:00:00.000Z' };
    expect(alertOverrideLine(o, now)).toBe('trial · org-budget off for user u2 · until 2026-12-10 00:00 UTC · a trial week · granted by ada');
    expect(alertOverrideLine(o, new Date('2026-12-11T00:00:00.000Z'))).toContain('expired 2026-12-10 00:00 UTC');
  });

  it('sends the org rules and the actions, notify always among them, only when they changed', () => {
    const was = { rules: [org], actions: ['notify', 'park', 'hold'] as const, overrides: [] };
    expect(orgPolicyBody(JSON.stringify([org]), ['notify', 'park', 'hold'], { ...was, actions: [...was.actions] })).toEqual({ ok: true, body: undefined });
    expect(orgPolicyBody('[]', ['notify', 'hold'], { ...was, actions: [...was.actions] })).toEqual({ ok: true, body: { rules: [], actions: ['notify', 'hold'] } });
    expect(orgPolicyBody('[]', ['park'], { ...was, actions: [...was.actions] })).toEqual({ ok: true, body: { rules: [], actions: ['notify', 'park'] } });
    expect(orgPolicyBody('{', ['notify'], { ...was, actions: [...was.actions] })).toEqual({ ok: false, error: 'Org rules: not JSON' });
    expect(orgPolicyBody('{}', ['notify'], { ...was, actions: [...was.actions] })).toEqual({ ok: false, error: 'Org rules: a JSON list of rules' });
  });

  it('sends a grant only when each field is there and it expires in the future', () => {
    const draft = { ...EMPTY_ALERT_OVERRIDE, name: ' trial ', rule: 'org-budget', user: 'u2', reason: 'a trial week', expires: '2026-12-10T00:00' };
    const checked = alertOverrideBody(draft, now);
    expect(checked.ok && checked.body).toMatchObject({ name: 'trial', rule: 'org-budget', user: 'u2', reason: 'a trial week' });
    expect(checked.ok && Date.parse(checked.body.expires)).toBe(Date.parse('2026-12-10T00:00'));
    expect(alertOverrideBody({ ...draft, name: '' }, now)).toEqual({ ok: false, error: 'Name: required' });
    expect(alertOverrideBody({ ...draft, rule: '' }, now)).toEqual({ ok: false, error: 'Rule: pick an org rule' });
    expect(alertOverrideBody({ ...draft, user: ' ' }, now)).toEqual({ ok: false, error: 'User: required' });
    expect(alertOverrideBody({ ...draft, reason: '' }, now)).toEqual({ ok: false, error: 'Reason: required' });
    expect(alertOverrideBody({ ...draft, expires: '' }, now)).toEqual({ ok: false, error: 'Expires: a date and time' });
    expect(alertOverrideBody({ ...draft, expires: '2026-12-01T00:00' }, now)).toEqual({ ok: false, error: 'Expires: a time in the future' });
  });
});
