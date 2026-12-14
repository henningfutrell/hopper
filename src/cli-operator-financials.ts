// `hopper usage financials` (issue #3022 part 1, design.md "Financials"): reads GET /api/usage/financials — the user's token
// ledger read as money over a range, per group, with the trend, forecast, unit cost and model mix —, and with `--csv` the
// rows as CSV. The daemon checks the range, group and filters and answers 400 for a bad one. Part 4: `usage financials
// settings [set …]`, the financials settings, GET /api/financials-settings or an admin's POST /ui/api/financials-settings.
// Part 5: `--by` user, project, tag (with `--tag <key>`), provider, harness or billing_mode, and `--project`.
// Part 6: `--idle-seat-value` and `--heavy-seat-value`, the seat thresholds of the subscription value.
// Part 7: `--reasoning-rise-factor`, `--reasoning-min-share` and `--reasoning-min-tokens`, the reasoning shift thresholds.
// Part 9: `--currency` and `--currency-rate`, the currency the view shows money in and how many of it one US dollar is.
// Issue #3321: `--by caller` or `--by class`, the spend by the part of the hopper that made the call, job and supporting apart.
// Part 11: `--work-units`, the units of work the view costs, as text (`name=outcome[:kind+kind]; …`, `none` for none).
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';
import { parseWorkUnits } from './domain/financials-units.ts';

export const FINANCIALS_USAGE = `  hopper usage financials [--range day|week|month|custom] [--from <date> --to <date>] [--by <group>] [--tag <key>]
                          [--repo <owner/repo>] [--model <model>] [--project <name>] [--key <row>] [--csv]
                                                     spend by repo, project, user, tag (--tag team|feature|environment|
                                                     cost_center|product), model, provider, tier, kind, harness, account,
                                                     billing_mode, machine, day, job, caller or class (default repo) this
                                                     month (default); caller and class add the supporting calls,
                                                     against the period before, equivalent and billed cost, with the run-rate
                                                     forecast, cost per merged pull request and per work unit, model mix,
                                                     oversized jobs, seat value and reasoning share per model;
                                                     --key lists one row's jobs; --csv prints the rows as CSV; estimated cost
  hopper usage financials settings                   the financials settings: default range, forecast method, thresholds,
                                                     columns, decimals, seat and reasoning shift thresholds, currency,
                                                     work units
  hopper usage financials settings set [--default-range day|week|month] [--forecast run_rate|trailing_average]
                          [--trailing-days <n>] [--columns <col,…>] [--decimals <n>] [--oversized-sizes small,large]
                          [--oversized-max-tokens <n>] [--cache-drop-share <0..1>] [--cache-min-ratio <0..1>]
                          [--cache-min-tokens <n>] [--idle-seat-value <n>] [--heavy-seat-value <n>]
                          [--reasoning-rise-factor <n>] [--reasoning-min-share <0..1>] [--reasoning-min-tokens <n>]
                          [--currency <code>] [--currency-rate <n>] [--work-units <name=outcome[:kind+kind]; …>|none]
                                                     change the ones named (admin); the currency and its rate per
                                                     US dollar are the view's: the API and the CSV answer US dollars;
                                                     a work unit's outcome: pull_request_merged, job_finished or
                                                     issue_closed, its kinds of work (code, research, proposal, tend)
                                                     one of its jobs must be of; --work-units replaces the list`;

const LINE = 'usage financials [--range day|week|month|custom] [--from <date> --to <date>] [--by <group>] [--tag <key>] [--repo <owner/repo>] [--model <model>] [--project <name>] [--key <row>] [--csv]';

const SETTINGS_LINE = 'usage financials settings [set [--default-range day|week|month] [--forecast run_rate|trailing_average] [--trailing-days <n>] [--columns <col,…>] [--decimals <n>] [--oversized-sizes small,large] [--oversized-max-tokens <n>] [--cache-drop-share <0..1>] [--cache-min-ratio <0..1>] [--cache-min-tokens <n>] [--idle-seat-value <n>] [--heavy-seat-value <n>] [--reasoning-rise-factor <n>] [--reasoning-min-share <0..1>] [--reasoning-min-tokens <n>] [--currency <code>] [--currency-rate <n>] [--work-units <name=outcome[:kind+kind]; …>|none]]';
const SETTING_OPTIONS = ['default-range', 'forecast', 'trailing-days', 'columns', 'decimals', 'oversized-sizes', 'oversized-max-tokens', 'cache-drop-share', 'cache-min-ratio', 'cache-min-tokens', 'idle-seat-value', 'heavy-seat-value', 'reasoning-rise-factor', 'reasoning-min-share', 'reasoning-min-tokens', 'currency', 'currency-rate', 'work-units'] as const;

/** `usage financials settings [set …]`: the body names only the options given; the daemon checks their bounds. */
function settingsCall(args: string[]): Call {
  if (args.length === 0) return { role: 'viewer', path: '/api/financials-settings' };
  let v: Partial<Record<(typeof SETTING_OPTIONS)[number], string>>;
  try {
    if (args[0] !== 'set') throw new Error('not set');
    v = parseArgs({ args: args.slice(1), allowPositionals: false, strict: true, options: Object.fromEntries(SETTING_OPTIONS.map((o) => [o, { type: 'string' as const }])) }).values as typeof v;
  } catch {
    throw usage(SETTINGS_LINE);
  }
  const num = (s: string | undefined): number | undefined => {
    if (s === undefined) return undefined;
    const n = Number(s);
    if (s.trim() === '' || !Number.isFinite(n)) throw usage(SETTINGS_LINE);
    return n;
  };
  const list = (s: string | undefined): string[] | undefined => s?.split(',').map((x) => x.trim()).filter(Boolean);
  const defined = (o: Record<string, unknown>): Record<string, unknown> | undefined => {
    const kept = Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined));
    return Object.keys(kept).length > 0 ? kept : undefined;
  };
  const units = v['work-units'] === undefined ? undefined : parseWorkUnits(v['work-units']);
  if (units && !units.ok) throw usage(`${SETTINGS_LINE}\n  --work-units: ${units.error}`);
  const body = defined({
    defaultRange: v['default-range'], forecast: v.forecast, trailingDays: num(v['trailing-days']), columns: list(v.columns), decimals: num(v.decimals),
    oversized: defined({ sizes: list(v['oversized-sizes']), maxTokens: num(v['oversized-max-tokens']) }),
    cacheShift: defined({ dropShare: num(v['cache-drop-share']), minRatio: num(v['cache-min-ratio']), minTokens: num(v['cache-min-tokens']) }),
    seats: defined({ idleValue: num(v['idle-seat-value']), heavyValue: num(v['heavy-seat-value']) }),
    reasoningShift: defined({ riseFactor: num(v['reasoning-rise-factor']), minShare: num(v['reasoning-min-share']), minTokens: num(v['reasoning-min-tokens']) }),
    currency: defined({ code: v.currency, perUsd: num(v['currency-rate']) }),
    workUnits: units?.ok ? units.units : undefined,
  });
  if (!body) throw usage(SETTINGS_LINE);
  return { role: 'admin', path: '/ui/api/financials-settings', body: async () => body };
}

export function financialsCall(args: string[]): Call {
  if (args[1] === 'settings') return settingsCall(args.slice(2));
  let parsed;
  try {
    parsed = parseArgs({ args: args.slice(1), allowPositionals: false, strict: true, options: { range: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, by: { type: 'string' }, tag: { type: 'string' }, repo: { type: 'string' }, model: { type: 'string' }, project: { type: 'string' }, key: { type: 'string' }, csv: { type: 'boolean' } } });
  } catch {
    throw usage(LINE);
  }
  const v = parsed.values;
  const p = new URLSearchParams();
  // Dates name a custom range by themselves.
  const range = v.range ?? (v.from !== undefined || v.to !== undefined ? 'custom' : undefined);
  if (range !== undefined) p.set('range', range);
  for (const k of ['from', 'to', 'by', 'tag', 'repo', 'model', 'project', 'key'] as const) if (v[k] !== undefined) p.set(k, v[k]);
  if (v.csv) p.set('format', 'csv');
  const q = p.toString();
  return { role: 'viewer', path: q ? `/api/usage/financials?${q}` : '/api/usage/financials', ...(v.csv ? { raw: true } : {}) };
}
