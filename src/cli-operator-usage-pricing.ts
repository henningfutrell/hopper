// The price book from the command line (issue #3021, design.md "The price book"): `hopper usage pricing` reads GET
// /api/usage/pricing — the user's own prices, the shipped ones, each account's billing mode and the unpriced models —;
// `set --file <json>` saves the fields the file names (`prices`, `accounts`), each whole — an admin's POST
// /ui/api/usage/pricing —, and `--reprice` lets it reprice spend already kept. The daemon checks the file. `hopper usage
// value [--months <n>]` (part 4) reads the value metrics, GET /api/usage/value. `hopper usage reconcile [--days <n>]` (part 6)
// reads the reconciliation of the ledger with the Analytics API's daily report, GET /api/usage/reconciliation.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';
import { fileBody } from './cli-operator-model-routing.ts';

export const USAGE_PRICING_USAGE = `  hopper usage pricing                               the price book: your own prices over the shipped list prices, how
                                                     each account is billed, and the models in the ledger with no price
  hopper usage pricing set --file <json> [--reprice] change the fields the file names (prices, accounts), each whole;
                                                     --reprice: a price from before today may reprice kept spend`;

const LINE = 'usage pricing [set --file <json> [--reprice]]';

export function usagePricingCall(args: string[]): Call {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, strict: true, options: { file: { type: 'string' }, reprice: { type: 'boolean' } } });
  } catch {
    throw usage(LINE);
  }
  const { values: v, positionals: [what, verb, ...extra] } = parsed;
  if (what !== 'pricing' || extra.length > 0) throw usage(LINE);
  if (verb === undefined && v.file === undefined && v.reprice === undefined) return { role: 'viewer', path: '/api/usage/pricing' };
  if (verb !== 'set' || v.file === undefined) throw usage(LINE);
  const file = v.file, reprice = v.reprice === true;
  return { role: 'admin', path: '/ui/api/usage/pricing', body: async () => { const b = fileBody(file); return reprice && b && typeof b === 'object' ? { ...b, reprice: true } : b; } };
}

export const USAGE_VALUE_USAGE = `  hopper usage value [--months <n>]                  value metrics (issue #3021 part 4): each account's and billing mode's spend per UTC
                                                     month, at list price and as billed, its seat value (the list-price
                                                     equivalent over the seat fee), per seat and per merged pull request;
                                                     the last n months, this one so far (default 3, at most 12)`;

const VALUE_LINE = 'usage value [--months <n>]';

/** `hopper usage value [--months <n>]`: GET /api/usage/value. The daemon checks the range and answers 400 for a bad one. */
export function usageValueCall(args: string[]): Call {
  let parsed;
  try {
    parsed = parseArgs({ args: args.slice(1), allowPositionals: false, strict: true, options: { months: { type: 'string' } } });
  } catch {
    throw usage(VALUE_LINE);
  }
  const months = parsed.values.months;
  if (months !== undefined && !/^\d+$/.test(months)) throw usage(VALUE_LINE);
  return { role: 'viewer', path: months === undefined ? '/api/usage/value' : `/api/usage/value?months=${months}` };
}

export const USAGE_RECONCILE_USAGE = `  hopper usage reconcile [--days <n>]                the token ledger beside the Analytics API's daily report (issue #3021 part 6):
                                                     each usage-based account's ledger cost and report cost per UTC day, and the
                                                     difference; the last n days up to yesterday (default 30, at most 90)`;

const RECONCILE_LINE = 'usage reconcile [--days <n>]';

/** `hopper usage reconcile [--days <n>]`: GET /api/usage/reconciliation. The daemon checks the range and answers 400 for a bad one. */
export function usageReconcileCall(args: string[]): Call {
  let parsed;
  try {
    parsed = parseArgs({ args: args.slice(1), allowPositionals: false, strict: true, options: { days: { type: 'string' } } });
  } catch {
    throw usage(RECONCILE_LINE);
  }
  const days = parsed.values.days;
  if (days !== undefined && !/^\d+$/.test(days)) throw usage(RECONCILE_LINE);
  return { role: 'viewer', path: days === undefined ? '/api/usage/reconciliation' : `/api/usage/reconciliation?days=${days}` };
}
