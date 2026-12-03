// The usage alerts' events (issue #3023, design.md "Usage alerts"): an alert a rule raised or cleared, a person's
// acknowledge or snooze of one, and an admin's change of the rules (part 25: and of the org layer's). Numbers only, never the text of a prompt. Part of
// EVENT_SCHEMAS (schemas.ts), with their docs (docs.ts) and examples (examples.ts). The rule's schema is the route's too.
import { z } from 'zod';
import { RUNAWAY_METRICS, USAGE_ALERT_ACTIONS } from '../domain/usage-alert-runaway.ts';
import { SPIKE_METRICS } from '../domain/usage-alert-spike.ts';
import { DRIFT_CHECKS } from '../domain/usage-alert-drift.ts';
import { PROMPT_BASELINE_DAYS_MAX, PROMPT_CHECKS } from '../domain/usage-alert-prompt.ts';
import { CONTENT_ALLOWED_HOSTS_MAX, CONTENT_CHECKS } from '../domain/usage-alert-content.ts';
import { RECONCILE_DAYS_MAX, RECONCILE_DIRECTIONS } from '../domain/usage-alert-reconcile.ts';
import { USAGE_ALERT_KINDS, USAGE_ALERT_SEVERITIES } from '../domain/usage-alerts.ts';

const strict = z.strictObject;

/** One usage alert rule, as `POST /ui/api/usage-alerts/rules` takes it and `usage_alert.rules_changed` records it. */
const common = {
  id: z.string(), on: z.boolean(), severity: z.enum(USAGE_ALERT_SEVERITIES),
  scope: z.discriminatedUnion('kind', [strict({ kind: z.literal('all') }), strict({ kind: z.literal('repo'), repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/) })]),
  cooldownMinutes: z.number().int().min(0).max(10_080), dailyCap: z.number().int().min(1).max(1000),
  quietHours: strict({ from: z.string(), to: z.string(), timeZone: z.string() }).optional(),
};
export const USAGE_ALERT_RULE = z.discriminatedUnion('kind', [
  strict({ kind: z.literal('budget'), ...common, thresholds: z.array(z.number().int().min(1).max(100)).max(10) }),
  strict({ kind: z.literal('runaway'), ...common, metric: z.enum(RUNAWAY_METRICS), limit: z.number().positive(), windowMinutes: z.number().int().min(1).max(1440), action: z.enum(USAGE_ALERT_ACTIONS) }),
  strict({ kind: z.literal('spike'), ...common, metric: z.enum(SPIKE_METRICS), per: z.literal('job').optional(), windowMinutes: z.number().int().min(1).max(1440), baselineDays: z.number().int().min(1).max(30), multiple: z.number().gt(1), minimum: z.number().min(0) }),
  strict({ kind: z.literal('drift'), ...common, check: z.enum(DRIFT_CHECKS), windowMinutes: z.number().int().min(1).max(1440) }),
  strict({ kind: z.literal('prompt'), ...common, check: z.enum(PROMPT_CHECKS), windowMinutes: z.number().int().min(1).max(1440), limit: z.number().gt(1), minimum: z.number().int().min(0), baselineDays: z.number().int().min(1).max(PROMPT_BASELINE_DAYS_MAX).optional() }),
  strict({ kind: z.literal('reconcile'), ...common, share: z.number().min(1).max(1000), minimum: z.number().min(0), days: z.number().int().min(1).max(RECONCILE_DAYS_MAX), direction: z.enum(RECONCILE_DIRECTIONS) }),
  strict({ kind: z.literal('content'), ...common, check: z.enum(CONTENT_CHECKS), allowedHosts: z.array(z.string()).max(CONTENT_ALLOWED_HOSTS_MAX).optional() }),
]);
const rules = strict({ rules: z.array(USAGE_ALERT_RULE) });
const policy = strict({
  rules: z.array(USAGE_ALERT_RULE), actions: z.array(z.enum(USAGE_ALERT_ACTIONS)),
  overrides: z.array(strict({ name: z.string(), rule: z.string(), user: z.string(), reason: z.string(), expires: z.string(), by: z.string(), at: z.string() })),
});
const budget = z.enum(['jobTokens', 'jobCostUsd', 'dayTokens', 'dayCostUsd', 'repoDayTokens', 'repoDayCostUsd', 'monthTokens', 'monthCostUsd', 'repoMonthTokens', 'repoMonthCostUsd', 'projectMonthTokens', 'projectMonthCostUsd', 'accountDayCostUsd']);

const raisedFields = {
  alertId: z.string(), rule: z.string(), kind: z.enum(USAGE_ALERT_KINDS), severity: z.enum(USAGE_ALERT_SEVERITIES), budget: budget.optional(),
  metric: z.enum(RUNAWAY_METRICS).optional(), windowMinutes: z.number().optional(), action: z.enum(USAGE_ALERT_ACTIONS).optional(),
  baselineDays: z.number().optional(), baseline: z.number().optional(), check: z.enum([...DRIFT_CHECKS, ...PROMPT_CHECKS, ...CONTENT_CHECKS]).optional(), promptHash: z.string().regex(/^[0-9a-f]{16}$/).optional(), model: z.string().optional(), harness: z.string().optional(), routedModel: z.string().optional(), subject: z.string(),
  period: z.string(), threshold: z.number(), used: z.number(), cap: z.number(), unit: z.enum(['tokens', 'USD', 'calls', 'retries', 'ratio', 'prompts']), repo: z.string().optional(), text: z.string(),
};

export const USAGE_ALERT_EVENT_SCHEMAS = {
  'usage_alert.raised': strict({ ...raisedFields, quiet: z.literal(true).optional() }),
  'usage_alert.quiet_ended': strict({ ...raisedFields, raisedAt: z.string() }),
  'usage_alert.cleared': strict({ alertId: z.string(), rule: z.string(), subject: z.string(), why: z.enum(['superseded', 'under', 'off']) }),
  'usage_alert.acknowledged': strict({ alertId: z.string(), by: z.string() }),
  'usage_alert.snoozed': strict({ alertId: z.string(), until: z.string(), by: z.string() }),
  'usage_alert.rules_changed': strict({ from: rules, to: rules, by: z.string() }),
  'usage_alert.policy_changed': strict({ from: policy, to: policy, by: z.string(), change: z.enum(['rules', 'override_granted', 'override_removed']) }),
} as const;

/** Their part of the event reference (docs.ts). */
export const USAGE_ALERT_EVENT_DOCS = {
  'usage_alert.raised': 'A usage alert rule raised an alert (issue #3023): for a budget rule (`kind` `budget`, with `budget`), a share of a budget (`threshold`, in percent) the spend reached at a checkpoint — `used` of `cap` in `unit` —, before the budget pause or hold fires; for a runaway job rule (`kind` `runaway`, with `metric`, `windowMinutes` and `action`), a job whose `windowMinutes` up to its last model call held `used` of its `metric` — tokens, `costUsd`, model `calls`, `retries`, or `repeats` (part 20: the most calls with one tool hash, the same tool uses; `unit` `calls`), `noPush` (part 21: the calls of the window after the job\'s last git push through the hopper; `unit` `calls`), `cacheWrites` (part 34: the tokens written to the cache, cache-write churn; `unit` `tokens`) —, the rule\'s limit (`cap`, also `threshold`) or more; with the action `park` the job is parked as the budget pause parks it; for a spike rule (`kind` `spike`, with `metric` — tokens or `costUsd` —, `windowMinutes`, `baselineDays` and `baseline`), the jobs of its scope used `used` in the `windowMinutes` that end now, the rule\'s multiple (`threshold`) of `baseline` — the median of the same window on each of the `baselineDays` before — and its minimum or more (`cap`: the higher of the two); a spike rule per job (part 22, `subject` `job:<id>`, on the job\'s timeline) looked at one job: its `used` a minute in the `windowMinutes` up to its last model call, the multiple of `baseline` — the median of the minutes with use of the jobs of the job\'s repository, every job\'s when it has none, in the `baselineDays` before the window — and its minimum a minute or more; for a drift rule (`kind` `drift`, with `check`, `model` and `windowMinutes`), a job whose `windowMinutes` up to its last model call held `used` calls of `model`, a model its routing policy does not allow (`check` `policy`), with no price in the price book (`unpriced`), or other than the model the job asked for (`served`); `threshold` and `cap` are 1, one alert per model and job; for a rogue prompt rule (`kind` `prompt`, with `check` and `windowMinutes`), from token counts only, a job whose `windowMinutes` up to its last model call read `used` times as many fresh input tokens (input and cache writes) as it wrote output tokens, the rule\'s limit (`cap`, also `threshold`) or more, in `unit` `ratio` (`check` `bloat`, prompt bloat), or whose context grew at each of its last `used` model calls with no compaction, in `unit` `calls` (`growth`); one alert per check and job, never the text of a prompt; with `check` `reasoning` (part 16), with `model`, `baselineDays` and `baseline`, the job\'s calls of `model` used `used` reasoning tokens, the rule\'s minimum (`cap`, also `threshold`) or more, in `unit` `tokens`, where that model\'s `baseline` calls in the `baselineDays` before the window, of the jobs of the job\'s repository, used none; one alert per model and job; with `check` `size` (part 17), with `baselineDays` and `baseline`, the job\'s largest prompt (the context of a call: input, cache reads and cache writes) in the window was `used` times `baseline` — the median context of the calls in the `baselineDays` before the window, of the jobs of the job\'s repository —, the rule\'s limit (`cap`, also `threshold`) or more, in `unit` `ratio`; one alert per job. With `check` `new` (part 18), with `model` or `harness`, `baselineDays` and `baseline`, the job\'s calls of a `model` or `harness` that none of the `baseline` calls in the `baselineDays` before the window, of the jobs of the job\'s repository, used — `baseline` the rule\'s limit or more — used `used` tokens, the rule\'s minimum (`cap`, also `threshold`) or more, in `unit` `tokens`; one alert per model or harness and job. With `check` `tier` (part 19), with `model` and `routedModel`, a job whose model route chose the cheap model `routedModel` ran `model`, which does not serve it, at `used` times its price per input token, the rule\'s limit (`cap`, also `threshold`) or more, in `unit` `ratio`, for the rule\'s minimum of tokens at least; one alert per model and job. With `check` `repeat` (part 23), a job whose window held `used` calls that were the first to answer one prompt, by its prompt hash (never its text), the rule\'s limit (`cap`, also `threshold`) or more, in `unit` `calls`, and whose answers to it used the rule\'s minimum of tokens at least; one alert per job. For a reconciliation rule (`kind` `reconcile`, part 14), the token ledger said a usage-based account cost `used` dollars on the UTC day `period`, and the Analytics API\'s daily report said `cap`: the ledger over the report (or, with the direction `either`, under it) by more than the rule\'s share (`threshold`, in percent) and its minimum; `subject` `account:<hash>`, a short hash of the account, never its email; one alert per account and day; for a content rule (`kind` `content`, part 24, opt-in and off by default, with `check` `secret`, `override` or `url`), a prompt of the job whose text the rule\'s local pattern check matched on the usage receiver, in memory: `promptHash`, the prompt\'s hash, never its text, with `used` and `cap` 1 in `unit` `prompts`; one alert per prompt hash and job. `subject`: `job:<id>` (the event is on the job\'s timeline), `day` or `month` (a budget rule\'s, part 10: `period` its UTC day or month), `project:<name>` (a budget rule\'s, the month budget of a project, issue #3022 part 14), `all` (a spike rule\'s, every job), `repo:<owner/name>` or `account:<hash>` (a reconciliation rule\'s); `period`: the UTC day of a day budget. Raised once per cause: not again while it is open, nor within the rule\'s cool-down after it cleared, nor past the rule\'s daily cap. Webhooks and the outbound channels (the Grok Bot routine) take it; `quiet` (part 8): raised in the rule\'s quiet hours, so the outbound channels do not send it, and webhooks still get it.',
  'usage_alert.cleared': 'A usage alert cleared (issue #3023): `superseded` — a higher share of the same budget took its place —, `under` — the spend is under every threshold again (a pick up, a raised cap, a new UTC day), a runaway job\'s window under its limit, a spike rule\'s window under its bar (per job: the job\'s rate a minute), a drift rule\'s window with no call of its model, or a rogue prompt rule\'s window that no longer holds its check, a reconciliation rule\'s day that no longer differs so or left its days —, or `off` — its rule is off or gone.',
  'usage_alert.acknowledged': 'A person acknowledged a usage alert (issue #3023), from the UI, the API or `hopper usage alerts ack`. It stays open until it clears.',
  'usage_alert.quiet_ended': 'The quiet hours of a usage alert\'s rule ended while the alert, raised in them (`usage_alert.raised` with `quiet`), was still open, and no person acknowledged or snoozed it (issue #3023 part 13): the alert\'s fields as raised, and `raisedAt`. Sent once, at the first spike pass (each minute) out of the quiet hours. Webhooks and the outbound channels (the Grok Bot routine) take it.',
  'usage_alert.snoozed': 'A person snoozed a usage alert until `until` (issue #3023): the open list leaves it out until then.',
  'usage_alert.rules_changed': 'An admin replaced the usage alert rules (issue #3023), from Settings, the API or `hopper usage alerts rules set`. Applies from the next checkpoint (a spike rule: from the next spike pass, each minute).',
  'usage_alert.policy_changed': 'The instance admin changed the org layer of the usage alert rules (issue #3023 part 25), in the instance\'s events: `change` `rules` (the org rules and the allowed `actions` replaced), `override_granted` (an override turns one org rule off for one user until it expires, with its reason) or `override_removed`; `from` and `to` are the whole org record. Applies from each user\'s next checkpoint or pass.',
} as const;

const ALERT = '7c1d9e2a-0000-4000-8000-000000003023';
const RULE = { id: 'budget', kind: 'budget', on: true, severity: 'warning', scope: { kind: 'all' }, thresholds: [50, 80, 100], cooldownMinutes: 60, dailyCap: 20 } as const;

/** Their examples (examples.ts). */
export const USAGE_ALERT_EVENT_EXAMPLES = {
  'usage_alert.raised': { alertId: ALERT, rule: 'budget', kind: 'budget', severity: 'warning', budget: 'jobTokens', subject: 'job:f3b1c2d4-0000-4000-8000-000000000001', period: '', threshold: 80, used: 812000, cap: 1000000, unit: 'tokens', repo: 'acme/app', text: 'The job reached 80% of its token budget: 812,000 of 1,000,000 tokens.' },
  'usage_alert.cleared': { alertId: ALERT, rule: 'budget', subject: 'job:f3b1c2d4-0000-4000-8000-000000000001', why: 'superseded' },
  'usage_alert.acknowledged': { alertId: ALERT, by: 'Pat' },
  'usage_alert.quiet_ended': { alertId: ALERT, rule: 'runaway-calls', kind: 'runaway', severity: 'warning', metric: 'calls', windowMinutes: 10, action: 'notify', subject: 'job:f3b1c2d4-0000-4000-8000-000000000001', period: '', threshold: 200, used: 250, cap: 200, unit: 'calls', repo: 'acme/app', text: 'The job made 250 model calls in 10 minutes, at the limit of 200 or over it.', raisedAt: '2026-12-02T23:00:00.000Z' },
  'usage_alert.snoozed': { alertId: ALERT, until: '2026-12-02T12:00:00.000Z', by: 'Pat' },
  'usage_alert.rules_changed': { from: { rules: [RULE] }, to: { rules: [{ ...RULE, thresholds: [80, 100] }] }, by: 'Pat' },
  'usage_alert.policy_changed': { from: { rules: [], actions: ['notify', 'park', 'hold'], overrides: [] }, to: { rules: [{ ...RULE, id: 'org-budget' }], actions: ['notify', 'hold'], overrides: [] }, by: 'Pat', change: 'rules' },
} as const;
