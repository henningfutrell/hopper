// Usage alerts (issue #3023, design.md "Usage alerts"): GET /api/usage/alerts, the user's raised alerts — open, snoozed or
// all —; a person's acknowledge or snooze of one (POST /ui/api/usage-alerts/:id, least role operator); and the rules, read
// at GET /api/usage-alerts/rules and replaced whole by an admin (POST /ui/api/usage-alerts/rules). `hopper usage alerts`
// calls them. Read at each checkpoint and spike pass, so a change applies without a restart. Part 5: the "would have fired"
// preview of rules not saved yet over the last days (POST /ui/api/usage-alerts/preview, least role operator), which changes nothing.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { USAGE_ALERT_STATES, usageAlertRulesProblem, usageAlertsOf, type UsageAlert, type UsageAlertSettings } from '../../domain/usage-alerts.ts';
import { userAlertRulesProblem } from '../../domain/usage-alert-policy.ts';
import { PREVIEW_DAYS_MAX, type UsageAlertPreview } from '../../domain/usage-alert-preview.ts';
import { USAGE_ALERT_RULE } from '../../events/usage-alert-schemas.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

export const usageAlertsQuery = z.object({
  state: z.enum(USAGE_ALERT_STATES).default('open').meta({ description: '`open` (default: open and not snoozed), `snoozed`, or `all`, cleared ones too' }),
  rule: z.string().min(1).optional(),
  job: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
export const usageAlertRulesBody = z.strictObject({ rules: z.array(USAGE_ALERT_RULE) });
export const usageAlertPreviewBody = z.strictObject({
  rules: z.array(USAGE_ALERT_RULE),
  days: z.number().int().min(1).max(PREVIEW_DAYS_MAX).default(PREVIEW_DAYS_MAX).meta({ description: `how many days before now to replay, 1 to ${PREVIEW_DAYS_MAX} (default ${PREVIEW_DAYS_MAX})` }),
});
export const usageAlertActBody = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('acknowledge') }),
  z.strictObject({ action: z.literal('snooze'), minutes: z.number().int().min(1).max(10_080) }),
]);

export const USAGE_ALERT_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage/alerts', tag: 'Machines and usage', summary: 'The usage alerts', description: 'Issue #3023: the alerts the usage alert rules raised, newest first, at most `limit` (default 200). Each: `rule`, `kind` (`budget`, `runaway`, `spike`, `drift`, `prompt`, `reconcile`, `content`), `severity`, `budget` (a budget rule\'s cap of the token budget), `metric`, `windowMinutes` and `action` (a runaway rule\'s), `baselineDays` and `baseline` (a spike rule\'s, with `metric` and `windowMinutes`), `check` and `model` (a drift rule\'s, with `windowMinutes`: the model that drifted), `check` (a rogue prompt rule\'s, `bloat`, `growth`, `reasoning`, `size`, `new`, `tier` or `repeat`, with `windowMinutes`; a content rule\'s, `secret`, `override` or `url`, with `promptHash`, the hash of the prompt it matched), `subject` (`job:<id>`, `day`, `month`, `all`, `repo:<owner/name>`, `account:<hash>`: a reconciliation rule\'s, a short hash of the account, never its email), `jobId`, `repo`, `period` (the UTC day of a day budget, the UTC month `YYYY-MM` of a month budget, the UTC day a reconciliation rule compared), `threshold` (percent; a runaway rule\'s limit; a spike rule\'s multiple; a drift rule\'s 1; a rogue prompt rule\'s limit; a reconciliation rule\'s share in percent, with `used` the ledger\'s dollars and `cap` the report\'s), `used` of `cap` in `unit` (`tokens`, `USD`, `calls`, `retries`, `ratio`, `prompts`), `text`, `raisedAt`, and when it cleared (`clearedAt`, `cleared`: `superseded`, `under`, `off`), was acknowledged (`acknowledgedAt`, `acknowledgedBy`) or is snoozed (`snoozedUntil`). Numbers only: never the text of a prompt. `hopper usage alerts` reads it.', query: usageAlertsQuery, returns: '`{ alerts: UsageAlert[] }`', errors: [400] },
  { method: 'post', path: '/ui/api/usage-alerts/:id', tag: 'Machines and usage', summary: 'Acknowledge or snooze a usage alert', description: 'Issue #3023. `acknowledge`: marked, it stays open until it clears (`usage_alert.acknowledged`). `snooze` with `minutes` (1 to 10080): the open list leaves it out until then (`usage_alert.snoozed`). 404: no such alert.', role: 'operator', body: usageAlertActBody, returns: '`UsageAlert`', errors: [400, 404] },
  { method: 'get', path: '/api/usage-alerts/rules', tag: 'Machines and usage', summary: 'The usage alert rules', description: 'Issue #3023: each rule — `id`, `kind` (`budget`: notify at shares of the token budget — a job\'s, the day\'s, a repository\'s day, the month\'s, a repository\'s month — before the budget pause or hold fires), `on`, `severity` (`info`, `warning`, `critical`), `scope` (`all`, or `repo` with `repo`), `thresholds` (a budget rule\'s, percent, default 50, 80 and 100); a `runaway` rule (one job\'s use in the `windowMinutes`, 1 to 1440, up to its last model call) has `metric` (`tokens`, `costUsd`, `calls`, `retries`, `repeats`: the most calls of the window with one tool hash, the same tool uses; `noPush`: the calls of the window after the job\'s last git push through the hopper; `cacheWrites`: part 34, the tokens written to the cache), `limit` and `action` (`notify`; `park`: parked as the budget pause parks it; or `hold`: new work in the runaway job\'s repository, every repository\'s when it has none, is held while the alert is open, unacknowledged and not snoozed); a `spike` rule (its scope\'s use in the `windowMinutes` that end now, 5 to 1440, against `baseline`: the median of the same window on each of the `baselineDays` before, 1 to 30) has `metric` (`tokens`, `costUsd`), `multiple` (more than 1) and `minimum` (a window under it never alerts); with `per` `job` (part 22) it looks at one job at its checkpoints: the job\'s use a minute in the `windowMinutes`, 1 to 60, up to its last model call, against the median minute with use of the jobs of the job\'s repository in the `baselineDays` before, `minimum` a minute; a `drift` rule (one job\'s model calls in the `windowMinutes`, 1 to 1440, up to its last model call; one alert per model) has `check`: `policy` (a model the routing policy does not allow), `unpriced` (a model with no price in the price book) or `served` (a model other than the one the job asked for); a `prompt` rule (rogue prompt, from token counts only: one job\'s model calls in the `windowMinutes`, 1 to 1440, up to its last model call; one alert per check) has `check`: `bloat` (the window\'s fresh input — input and cache writes — is `limit`, a ratio of more than 1, times its output or more, and `minimum` tokens at least) or `growth` (the context grew at each of the last `limit` model calls in a row, 2 to 500, with no compaction, to `minimum` tokens at least) or `repeat` (part 23: the most calls of the window that were the first to answer one prompt, by its prompt hash, never its text, are `limit`, 2 to 500, or more, and their tokens `minimum` at least); a `reconcile` rule (the token ledger\'s cost of each usage-based account on each UTC day of its last `days`, 1 to 30, up to yesterday, against the Analytics API\'s daily report; scope `all` only; one alert per account and day; the pass runs at most once an hour) has `share` (percent, 1 to 1000), `minimum` (dollars: a smaller difference never alerts) and `direction` (`above`: the ledger over the report only, as the report also counts use outside the hopper; `either`: over or under it); a `content` rule (part 24, opt-in: the text of each prompt a job\'s Claude exports to the usage receiver, checked in memory by a local pattern; while one is on, and only then, a job exports the text of its prompts; the alert keeps the prompt\'s hash, never its text; one alert per prompt hash and job) has `check`: `secret` (a token or a key), `override` (an instruction to ignore the agent\'s rules) or `url` (a URL to a host other than its `allowedHosts`, at most 50, and their subdomains; loopback and private addresses are not external); `cooldownMinutes` (default 60: a key that cleared is not raised again sooner), `dailyCap` (default 20 alerts a UTC day), and `quietHours` (optional, `{ from, to, timeZone }`: times `HH:MM` that differ and an IANA time zone; an alert raised in them is marked `quiet` and the outbound channels do not send it; a `to` before `from` passes midnight). Default: the `budget` rule, and the `runaway-calls` (200 model calls in 10 minutes), `runaway-cost` ($25 in 10 minutes) `runaway-repeats` (the same tool call 10 times in 10 minutes) and `runaway-no-push` (info: 150 model calls with no push in 60 minutes) rules, and the `spike-tokens` (2,000,000 tokens at least) and `spike-cost` ($10 at least) rules — 3 times the median of the same hour over 14 days —, and the `drift-policy` (warning), `drift-unpriced` and `drift-served` (info) rules over 60 minutes, and the `prompt-bloat` (20 times, 1,000,000 tokens at least), `prompt-growth` (30 calls in a row, to 300,000 tokens at least) and `prompt-repeat` (the same prompt 5 times, 10,000 tokens at least) rules over 60 minutes (info), and the `reconcile-cost` rule (the ledger over the report by more than 10% and $1, on each of 7 days, info), all on, notify only; and the `content-secret`, `content-override` (warning) and `content-url` (info, allowing github.com and githubusercontent.com) rules, off.', returns: '`UsageAlertSettings`' },
  { method: 'post', path: '/ui/api/usage-alerts/preview', tag: 'Machines and usage', summary: 'Preview usage alert rules', description: 'Issue #3023, the "would have fired" preview: the rules given (checked as a save checks them, not saved) replayed over the usage events of the last `days`, up to the last whole minute, with the cool-down and the daily cap, as if each were on. A `spike` rule is replayed at each whole minute, as the spike pass runs; a `runaway` rule at each model call of a job, as when each call comes in on its own; a `drift` rule (part 28) at each model call too, with each job\'s routing policy as it is now and the price book on the day of each call; a `prompt` rule at each model call too, its `tier` check (part 29) with each job\'s model route and the price book on the day of each call, its `reasoning`, `size` and `new` checks (part 30) against the calls of the `baselineDays` before each window; a `spike` rule per job (part 31) at each model call of a job, against the usual minute of the `baselineDays` before each window; a `budget` rule (part 32) at each model call of a job, with the caps as they are now, the spend from the usage events from the start of the first UTC day (month, with a month cap on); a `content` rule (no prompt text is kept) and a `reconcile` rule (it reads the daily report, not the usage events) are not previewed (`previewed: false`, `why`). For each rule: `raised`, how many alerts it would have raised, and `alerts`, the newest 100 of them (`raisedAt`, `clearedAt` and `cleared` when it would have cleared, `subject`, `jobId`, `repo`, `threshold`, `used`, `cap`, `unit`, `text`). `truncated`: more than 200,000 model calls, and the runaway, rogue prompt, drift, per-job spike and budget rules saw only the first. Changes nothing, raises nothing and sends nothing.', role: 'operator', body: usageAlertPreviewBody, returns: '`UsageAlertPreview`', errors: [400] },
  { method: 'post', path: '/ui/api/usage-alerts/rules', tag: 'Machines and usage', summary: 'Replace the usage alert rules', description: 'Issue #3023: the whole list of the user\'s own rules (the user layer), at most 50 rules, each id once and none starting with `org-`, which is the org layer\'s (`usage_alert.rules_changed`, part 25: `GET /api/usage-alerts/policy` shows the rules of both layers). An empty list turns every alert off. Applies from the next checkpoint, or the next spike pass (each minute) for a spike rule that is not per job; the open alerts of a rule turned off or taken away clear then.', role: 'admin', body: usageAlertRulesBody, returns: '`UsageAlertSettings`', errors: [400] },
];

export const usageAlertRulesView = (t: Pick<TenantParts, 'store'>): UsageAlertSettings => usageAlertsOf(t.store.settings.getUsageAlerts());

export function registerUsageAlertRoutes(app: FastifyInstance, o: { operator: Guard; admin: Guard; tenant: (req: FastifyRequest) => TenantParts; clock: { now(): Date } }): void {
  app.get('/api/usage/alerts', async (req): Promise<{ alerts: UsageAlert[] }> => {
    const q = parseWith(usageAlertsQuery, req.query);
    return { alerts: o.tenant(req).store.usageAlerts.list({ state: q.state, now: o.clock.now().toISOString(), limit: q.limit, ...(q.rule ? { rule: q.rule } : {}), ...(q.job ? { jobId: q.job } : {}) }) };
  });
  app.post('/ui/api/usage-alerts/preview', o.operator, async (req): Promise<UsageAlertPreview> => {
    const b = parseWith(usageAlertPreviewBody, req.body);
    const rules = { rules: b.rules } as UsageAlertSettings;
    const problem = usageAlertRulesProblem(rules);
    if (problem) throw new HttpError(400, problem);
    const to = Math.floor(o.clock.now().getTime() / 60_000) * 60_000;
    return o.tenant(req).engine.checkpoints.preview(rules.rules, { from: new Date(to - b.days * 86_400_000).toISOString(), to: new Date(to).toISOString() });
  });
  app.post('/ui/api/usage-alerts/:id', o.operator, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to act on a usage alert');
    const { id } = req.params as { id: string };
    const b = parseWith(usageAlertActBody, req.body);
    const t = o.tenant(req), now = o.clock.now(), by = personOf(s);
    return t.store.tx(() => {
      if (!t.store.usageAlerts.get(id)) throw new HttpError(404, `no usage alert ${id}`);
      if (b.action === 'acknowledge') {
        const a = t.store.usageAlerts.update(id, { acknowledgedAt: now.toISOString(), acknowledgedBy: by })!;
        t.store.events.append({ type: 'usage_alert.acknowledged', ...(a.subject.startsWith('job:') && a.jobId ? { jobId: a.jobId } : {}), data: { alertId: id, by } });
        return a;
      }
      const until = new Date(now.getTime() + b.minutes * 60_000).toISOString();
      const a = t.store.usageAlerts.update(id, { snoozedUntil: until })!;
      t.store.events.append({ type: 'usage_alert.snoozed', ...(a.subject.startsWith('job:') && a.jobId ? { jobId: a.jobId } : {}), data: { alertId: id, until, by } });
      return a;
    });
  });
  app.get('/api/usage-alerts/rules', async (req) => usageAlertRulesView(o.tenant(req)));
  app.post('/ui/api/usage-alerts/rules', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the usage alert rules');
    const to = parseWith(usageAlertRulesBody, req.body) as UsageAlertSettings;
    const problem = usageAlertRulesProblem(to) ?? userAlertRulesProblem(to.rules);
    if (problem) throw new HttpError(400, problem);
    const t = o.tenant(req);
    t.store.tx(() => {
      const from = usageAlertRulesView(t);
      if (JSON.stringify(from) === JSON.stringify(to)) return;
      t.store.settings.setUsageAlerts(to);
      t.store.events.append({ type: 'usage_alert.rules_changed', data: { from, to, by: personOf(s) } });
    });
    return usageAlertRulesView(t);
  });
}
