// Usage alert rules in the policy layers (issue #3023 part 25, design.md "Usage alerts"; the layers of issue #3020). The
// **org** layer is the hopper's record (`usageAlertPolicy` in the instance's settings), which only the instance admin
// saves: its rules, which every user's jobs get (an org rule's id starts with `org-`; an org rule scoped to a repository is
// the **project** layer), the actions a rule may take, and the overrides. The **user** layer is each user's own rules (the
// `usageAlerts` record): it adds rules, and a stricter threshold is a rule of its own; it can never turn an org rule off,
// and a user rule with an org rule's id is shadowed. Only an admin's **alert override**, with a reason and an expiry, turns
// one org rule off for one user. The **job** layer is the job's routing policy (`promptRules`, `contentChecks`). A rule
// whose action the org does not allow notifies only. Pure.
import { USAGE_ALERT_ACTIONS, type UsageAlertAction } from './usage-alert-runaway.ts';
import { usageAlertRulesProblem, usageAlertsOf, type UsageAlertRule, type UsageAlertSettings } from './usage-alerts.ts';

export const ORG_RULE_PREFIX = 'org-';

/** An admin's turn-off of one org rule for one user, until `expires`. */
export interface UsageAlertOverride { name: string; rule: string; user: string; reason: string; expires: string; by: string; at: string }

/** The org layer's record. `actions`: what a rule may do; `notify` always. */
export interface UsageAlertPolicy { rules: UsageAlertRule[]; actions: UsageAlertAction[]; overrides: UsageAlertOverride[] }

export const DEFAULT_ALERT_POLICY: UsageAlertPolicy = { rules: [], actions: [...USAGE_ALERT_ACTIONS], overrides: [] };
export const MAX_ALERT_OVERRIDES = 100;

/** The stored record, or the default for each part it leaves out. */
export const alertPolicyOf = (p: Partial<UsageAlertPolicy> | undefined): UsageAlertPolicy =>
  ({ rules: p?.rules ?? [], actions: p?.actions ?? [...USAGE_ALERT_ACTIONS], overrides: p?.overrides ?? [] });

/** What is wrong with an org record, or undefined. */
export function alertPolicyProblem(p: UsageAlertPolicy): string | undefined {
  if (!p.actions.includes('notify')) return 'actions: notify is always allowed';
  if (new Set(p.actions).size !== p.actions.length) return 'actions: name each action once';
  const rules = usageAlertRulesProblem({ rules: p.rules });
  if (rules) return rules;
  for (const r of p.rules) {
    if (!r.id.startsWith(ORG_RULE_PREFIX)) return `org rule ${r.id}: its id starts with ${ORG_RULE_PREFIX}`;
    if (r.kind === 'runaway' && !p.actions.includes(r.action)) return `org rule ${r.id}: the action ${r.action} is not one the org allows`;
  }
  if (p.overrides.length > MAX_ALERT_OVERRIDES) return `at most ${MAX_ALERT_OVERRIDES} overrides`;
  for (const o of p.overrides) if (!p.rules.some((r) => r.id === o.rule)) return `override ${o.name}: the org has no rule ${o.rule}`;
  return undefined;
}

/** What is wrong with a user's own rules beyond `usageAlertRulesProblem`: an id of the org layer. */
export function userAlertRulesProblem(rules: readonly UsageAlertRule[]): string | undefined {
  const r = rules.find((x) => x.id.startsWith(ORG_RULE_PREFIX));
  return r ? `rule ${r.id}: an id that starts with ${ORG_RULE_PREFIX} is the org layer's` : undefined;
}

/** One rule as the layers give it to a user: `override`, the override that turned it off; `actionCapped`, the action the org does not allow; `shadowed`, a user rule with an org rule's id, which does not apply. */
export interface EffectiveAlertRule { layer: 'org' | 'user'; rule: UsageAlertRule; override?: string; actionCapped?: UsageAlertAction; shadowed?: true }

interface LayerInput { org?: UsageAlertPolicy; user: Partial<UsageAlertSettings> | undefined; userId: string; now: Date }

/** Each rule of both layers, org first, with what the layers did to it. */
export function effectiveAlertRuleLayers(o: LayerInput): EffectiveAlertRule[] {
  const org = o.org ?? DEFAULT_ALERT_POLICY, user = usageAlertsOf(o.user).rules;
  const live = org.overrides.filter((x) => x.user === o.userId && Date.parse(x.expires) > o.now.getTime());
  const capped = (e: EffectiveAlertRule): EffectiveAlertRule =>
    e.rule.kind === 'runaway' && !org.actions.includes(e.rule.action) ? { ...e, rule: { ...e.rule, action: 'notify' }, actionCapped: e.rule.action } : e;
  const orgIds = new Set(org.rules.map((r) => r.id));
  return [
    ...org.rules.map((rule): EffectiveAlertRule => {
      const off = live.find((x) => x.rule === rule.id);
      return off ? { layer: 'org', rule: { ...rule, on: false }, override: off.name } : capped({ layer: 'org', rule });
    }),
    ...user.map((rule): EffectiveAlertRule => (orgIds.has(rule.id) ? { layer: 'user', rule, shadowed: true } : capped({ layer: 'user', rule }))),
  ];
}

/** The rules that apply to the user's jobs: the org's, then the user's own. */
export const effectiveAlertRules = (o: LayerInput): UsageAlertRule[] => effectiveAlertRuleLayers(o).filter((e) => !e.shadowed).map((e) => e.rule);
