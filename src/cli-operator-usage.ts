// The token ledger from the command line (issue #2302, design.md "The token ledger"): `hopper usage tokens` reads GET
// /api/usage/tokens — the user's token use and estimated cost by repository, or by the group, split and filters it is given —,
// and with `--job` one job's, GET /api/jobs/:id/tokens. The daemon checks the filters and answers 400 for a bad one.
// `hopper usage budget [set …]` (part 3): the token budget, GET /api/token-budget, or an admin's POST /ui/api/token-budget;
// with the day caps, in all and per repository (part 5). `usage model-routing` and `usage job-budget`: cli-operator-model-routing.ts.
// `usage limits` (issue #2932), `usage meter` and `usage day-budget` (issue #2966): cli-operator-usage-limits.ts.
// `usage analytics [--days <n>]` (issue #2966 part 4): the daily usage trend, GET /api/usage/daily.
// `usage financials` (issue #3022): cli-operator-financials.ts. `usage alerts` (issue #3023): cli-operator-usage-alerts.ts.
// `usage stats` and `usage pull` (issue #3076): the usage pull, cli-operator-usage-pull.ts.
// `usage events [filters]` (issue #3019): the usage events, GET /api/usage/events; with `--job`, GET /api/jobs/:id/usage.
// `usage pricing`, `usage value` and `usage reconcile` (issue #3021): the price book, billing modes and value metrics, cli-operator-usage-pricing.ts. `usage attribution` (part 2):
// the projects, cli-operator-usage-attribution.ts; `usage tokens --by tag --tag <key>` groups by one tag key.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';
import { MODEL_ROUTING_USAGE, modelRoutingCall } from './cli-operator-model-routing.ts';
import { FINANCIALS_USAGE, financialsCall } from './cli-operator-financials.ts';
import { dayBudgetCall, meterCall, USAGE_LIMITS_USAGE, usageLimitsCall } from './cli-operator-usage-limits.ts';
import { USAGE_ALERTS_USAGE, usageAlertsCall } from './cli-operator-usage-alerts.ts'; import { USAGE_PULL_USAGE, usagePullCall, usageStatsCall } from './cli-operator-usage-pull.ts';
import { USAGE_PRICING_USAGE, USAGE_RECONCILE_USAGE, USAGE_VALUE_USAGE, usagePricingCall, usageReconcileCall, usageValueCall } from './cli-operator-usage-pricing.ts'; import { USAGE_ATTRIBUTION_USAGE, usageAttributionCall } from './cli-operator-usage-attribution.ts';

export const USAGE_USAGE = `  hopper usage tokens [--repo <owner/repo>] [--since <date>] [--by <group>] [--split <group>] [--tag <key>]
                                                     token use and cost by job, issue, repo, machine, lane, account, model, day, harness,
                                                     provider, billing_mode, user, project, tag, caller or class (default repo), each group split by a second one with --split, with the top spenders;
                                                     --tag: the tag key of a tag group (team, feature, environment, cost_center, product); caller and class
                                                     (the part of the hopper that made the call; job or supporting) add the supporting calls; counts only
  hopper usage tokens --job <id>                     one job's token use and estimated cost, per model
  hopper usage events [--job <id>] [--repo <owner/repo>] [--harness <name>] [--model <id>] [--caller <name>] [--class job|supporting]
                      [--since <date>] [--until <date>] [--limit <n>] [--before <cursor>]
                                                     the usage events: one record per model call of a job's harness, newest
                                                     first; with --job alone, that job's, how it is metered and the model it
                                                     asked for next to the models it ran; counts only
  hopper usage analytics [--days <n>]                the daily usage kept from the Analytics API: each account's cost, tokens and
                                                     Claude Code work per UTC day, the last n days up to yesterday (default 30,
                                                     at most 90); counts only
  hopper usage budget                                the token budget: the most one job may spend before it is paused, and the
                                                     most the jobs, or each repository's, may spend in a UTC day before none starts
  hopper usage budget set [--job-tokens <n>] [--job-cost <usd>] [--day-tokens <n>] [--day-cost <usd>]
                          [--repo-day-tokens <n>] [--repo-day-cost <usd>] [--month-tokens <n>] [--month-cost <usd>]
                          [--repo-month-tokens <n>] [--repo-month-cost <usd>]
                                                     change it; 0 turns that cap off; a month cap counts a UTC month
${FINANCIALS_USAGE}
${USAGE_ALERTS_USAGE}
${USAGE_PULL_USAGE}
${MODEL_ROUTING_USAGE}
${USAGE_PRICING_USAGE}
${USAGE_VALUE_USAGE}
${USAGE_RECONCILE_USAGE}
${USAGE_ATTRIBUTION_USAGE}
${USAGE_LIMITS_USAGE}`;

const LINE = 'usage tokens [--repo <owner/repo>] [--since <date>] [--by <group>] [--split <group>] [--tag <key>] | usage tokens --job <id> | usage budget [set [--job-tokens <n>] [--job-cost <usd>] [--day-tokens <n>] [--day-cost <usd>] [--repo-day-tokens <n>] [--repo-day-cost <usd>] [--month-tokens <n>] [--month-cost <usd>] [--repo-month-tokens <n>] [--repo-month-cost <usd>] [--project-month-tokens <n>] [--project-month-cost <usd>]]';

/** Each cap's option, and the field it sets. */
const CAPS = [['job-tokens', 'jobTokens'], ['job-cost', 'jobCostUsd'], ['day-tokens', 'dayTokens'], ['day-cost', 'dayCostUsd'], ['repo-day-tokens', 'repoDayTokens'], ['repo-day-cost', 'repoDayCostUsd'],
  ['month-tokens', 'monthTokens'], ['month-cost', 'monthCostUsd'], ['repo-month-tokens', 'repoMonthTokens'], ['repo-month-cost', 'repoMonthCostUsd'],
  ['project-month-tokens', 'projectMonthTokens'], ['project-month-cost', 'projectMonthCostUsd']] as const;

const ANALYTICS_LINE = 'usage analytics [--days <n>]';

/** `hopper usage analytics [--days <n>]`: the daily usage trend. The daemon checks the number and answers 400 for a bad one. */
function analyticsCall(args: string[]): Call {
  let parsed;
  try {
    parsed = parseArgs({ args: args.slice(1), allowPositionals: false, strict: true, options: { days: { type: 'string' } } });
  } catch {
    throw usage(ANALYTICS_LINE);
  }
  const days = parsed.values.days;
  if (days !== undefined && !/^\d+$/.test(days)) throw usage(ANALYTICS_LINE);
  return { role: 'viewer', path: days === undefined ? '/api/usage/daily' : `/api/usage/daily?days=${days}` };
}

const EVENTS_LINE = 'usage events [--job <id>] [--repo <owner/repo>] [--harness <name>] [--model <id>] [--caller <name>] [--class job|supporting] [--since <date>] [--until <date>] [--limit <n>] [--before <cursor>]';
const EVENT_FILTERS = ['job', 'repo', 'harness', 'model', 'caller', 'class', 'since', 'until', 'limit', 'before'] as const;

/** `hopper usage events [filters]`: the usage events. The daemon checks the filters and answers 400 for a bad one. */
function eventsCall(args: string[]): Call {
  let parsed;
  try {
    parsed = parseArgs({ args: args.slice(1), allowPositionals: false, strict: true, options: Object.fromEntries(EVENT_FILTERS.map((k) => [k, { type: 'string' }])) as Record<(typeof EVENT_FILTERS)[number], { type: 'string' }> });
  } catch {
    throw usage(EVENTS_LINE);
  }
  const v = parsed.values;
  if (v.job !== undefined && EVENT_FILTERS.every((k) => k === 'job' || v[k] === undefined)) return { role: 'viewer', path: `/api/jobs/${encodeURIComponent(v.job)}/usage` };
  const p = new URLSearchParams();
  for (const k of EVENT_FILTERS) if (v[k] !== undefined) p.set(k, v[k]);
  const q = p.toString();
  return { role: 'viewer', path: q ? `/api/usage/events?${q}` : '/api/usage/events' };
}

const amount = (s: string | undefined): number | undefined => {
  if (s === undefined) return undefined;
  if (!/^\d+(\.\d+)?$/.test(s)) throw usage(LINE);
  return Number(s);
};

export function usageCall(args: string[]): Call {
  if (args[0] === 'model-routing' || args[0] === 'job-budget') return modelRoutingCall(args);
  if (args[0] === 'limits') return usageLimitsCall(args);
  if (args[0] === 'meter') return meterCall(args);
  if (args[0] === 'day-budget') return dayBudgetCall(args);
  if (args[0] === 'analytics') return analyticsCall(args);
  if (args[0] === 'financials') return financialsCall(args);
  if (args[0] === 'events') return eventsCall(args);
  if (args[0] === 'alerts') return usageAlertsCall(args);
  if (args[0] === 'stats') return usageStatsCall(args); if (args[0] === 'pull') return usagePullCall(args);
  if (args[0] === 'pricing') return usagePricingCall(args); if (args[0] === 'attribution') return usageAttributionCall(args); if (args[0] === 'value') return usageValueCall(args); if (args[0] === 'reconcile') return usageReconcileCall(args);
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, strict: true, options: { job: { type: 'string' }, repo: { type: 'string' }, since: { type: 'string' }, by: { type: 'string' }, split: { type: 'string' }, tag: { type: 'string' }, ...Object.fromEntries(CAPS.map(([o]) => [o, { type: 'string' as const }])) } });
  } catch {
    throw usage(LINE);
  }
  const { values: v, positionals } = parsed;
  const ledger = v.job !== undefined || v.repo !== undefined || v.since !== undefined || v.by !== undefined || v.split !== undefined || v.tag !== undefined;
  const given = v as Record<string, string | undefined>;
  const caps = CAPS.some(([o]) => given[o] !== undefined);
  if (positionals[0] === 'budget' && !ledger) {
    if (positionals.length === 1 && !caps) return { role: 'viewer', path: '/api/token-budget' };
    if (positionals.length !== 2 || positionals[1] !== 'set' || !caps) throw usage(LINE);
    const body = Object.fromEntries(CAPS.flatMap(([o, field]) => { const n = amount(given[o]); return n === undefined ? [] : [[field, n]]; }));
    return { role: 'admin', path: '/ui/api/token-budget', body: async () => body };
  }
  if (caps) throw usage(LINE);
  if (positionals.length !== 1 || positionals[0] !== 'tokens') throw usage(LINE);
  if (v.job !== undefined) {
    if (v.repo !== undefined || v.since !== undefined || v.by !== undefined || v.split !== undefined || v.tag !== undefined || !v.job) throw usage(LINE);
    return { role: 'viewer', path: `/api/jobs/${encodeURIComponent(v.job)}/tokens` };
  }
  const p = new URLSearchParams();
  for (const k of ['by', 'split', 'tag', 'repo', 'since'] as const) if (v[k] !== undefined) p.set(k, v[k]);
  const q = p.toString();
  return { role: 'viewer', path: q ? `/api/usage/tokens?${q}` : '/api/usage/tokens' };
}
