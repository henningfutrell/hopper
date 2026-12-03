// The org layer of the usage alert rules in Settings (issue #3023 part 26, design.md "Usage alerts"): each rule that applies
// to the user's jobs in one line with its layer and what the layers did to it, an alert override in one line, and what a
// save of the org rules and a grant of an override send. The daemon checks each body (POST /ui/api/usage-alerts/policy*).
// Pure.
import { ruleLine } from './usage-alerts.ts';
import type { EffectiveAlertRule, UsageAlertAction, UsageAlertOverride, UsageAlertPolicy } from './wire.ts';

const utc = (iso: string): string => `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** The actions an org may allow, in order; notify always. */
export const ALERT_ACTIONS: readonly UsageAlertAction[] = ['notify', 'park', 'hold'];

/** A rule that applies, in one line: its layer, the rule, and what the layers did to it. */
export function effectiveLine(e: EffectiveAlertRule): string {
  const parts = [e.layer === 'org' ? 'Org' : 'Yours', ruleLine(e.rule)];
  if (e.override) parts.push(`turned off for you by override ${e.override}`);
  if (e.actionCapped) parts.push(`${e.actionCapped} is not an action the org allows: notifies only`);
  if (e.shadowed) parts.push('shadowed by the org rule of the same id: does not apply');
  return parts.join(' · ');
}

/** An override in one line: the rule it turns off, for whom, until when (or that it expired), why and who granted it. */
export const alertOverrideLine = (o: UsageAlertOverride, now: Date): string =>
  [o.name, `${o.rule} off for user ${o.user}`, `${Date.parse(o.expires) > now.getTime() ? 'until' : 'expired'} ${utc(o.expires)}`, o.reason, `granted by ${o.by}`].join(' · ');

type Checked<T> = { ok: true; body: T } | { ok: false; error: string };

/** What a save of the org layer sends: its rules and actions, notify always among them; nothing when neither changed. */
export function orgPolicyBody(text: string, actions: readonly UsageAlertAction[], was: UsageAlertPolicy): Checked<{ rules: unknown[]; actions: UsageAlertAction[] } | undefined> {
  let rules: unknown;
  try { rules = JSON.parse(text); } catch { return { ok: false, error: 'Org rules: not JSON' }; }
  if (!Array.isArray(rules)) return { ok: false, error: 'Org rules: a JSON list of rules' };
  const allowed = ALERT_ACTIONS.filter((a) => a === 'notify' || actions.includes(a));
  const same = JSON.stringify(rules) === JSON.stringify(was.rules) && JSON.stringify(allowed) === JSON.stringify(ALERT_ACTIONS.filter((a) => was.actions.includes(a)));
  return { ok: true, body: same ? undefined : { rules, actions: allowed } };
}

export interface AlertOverrideDraft { name: string; rule: string; user: string; reason: string; expires: string }
export const EMPTY_ALERT_OVERRIDE: AlertOverrideDraft = { name: '', rule: '', user: '', reason: '', expires: '' };

/** The override a grant sends, or what is wrong with the form. */
export function alertOverrideBody(d: AlertOverrideDraft, now: Date): Checked<{ name: string; rule: string; user: string; reason: string; expires: string }> {
  const name = d.name.trim(), rule = d.rule.trim(), user = d.user.trim(), reason = d.reason.trim();
  if (!name) return { ok: false, error: 'Name: required' };
  if (!rule) return { ok: false, error: 'Rule: pick an org rule' };
  if (!user) return { ok: false, error: 'User: required' };
  if (!reason) return { ok: false, error: 'Reason: required' };
  const at = Date.parse(d.expires);
  if (!Number.isFinite(at)) return { ok: false, error: 'Expires: a date and time' };
  if (at <= now.getTime()) return { ok: false, error: 'Expires: a time in the future' };
  return { ok: true, body: { name, rule, user, reason, expires: new Date(at).toISOString() } };
}
