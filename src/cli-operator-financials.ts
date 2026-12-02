// `hopper usage financials` (issue #3022 part 1, design.md "Financials"): reads GET /api/usage/financials — the user's token
// ledger read as money over a range, per group, with the trend, forecast, unit cost and model mix —, and with `--csv` the
// rows as CSV. The daemon checks the range, group and filters and answers 400 for a bad one.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';

export const FINANCIALS_USAGE = `  hopper usage financials [--range day|week|month|custom] [--from <date> --to <date>] [--by <group>]
                          [--repo <owner/repo>] [--model <model>] [--key <row>] [--csv]
                                                     spend by repo, model, tier, kind, account, machine, day or job (default
                                                     repo) this month (default), against the period before, with the run-rate
                                                     forecast, cost per merged pull request, model mix and oversized jobs;
                                                     --key lists one row's jobs; --csv prints the rows as CSV; estimated cost`;

const LINE = 'usage financials [--range day|week|month|custom] [--from <date> --to <date>] [--by <group>] [--repo <owner/repo>] [--model <model>] [--key <row>] [--csv]';

export function financialsCall(args: string[]): Call {
  let parsed;
  try {
    parsed = parseArgs({ args: args.slice(1), allowPositionals: false, strict: true, options: { range: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, by: { type: 'string' }, repo: { type: 'string' }, model: { type: 'string' }, key: { type: 'string' }, csv: { type: 'boolean' } } });
  } catch {
    throw usage(LINE);
  }
  const v = parsed.values;
  const p = new URLSearchParams();
  // Dates name a custom range by themselves.
  const range = v.range ?? (v.from !== undefined || v.to !== undefined ? 'custom' : undefined);
  if (range !== undefined) p.set('range', range);
  for (const k of ['from', 'to', 'by', 'repo', 'model', 'key'] as const) if (v[k] !== undefined) p.set(k, v[k]);
  if (v.csv) p.set('format', 'csv');
  const q = p.toString();
  return { role: 'viewer', path: q ? `/api/usage/financials?${q}` : '/api/usage/financials', ...(v.csv ? { raw: true } : {}) };
}
