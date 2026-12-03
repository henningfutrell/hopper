// The price book from the command line (issue #3021, design.md "The price book"): `hopper usage pricing` reads GET
// /api/usage/pricing — the user's own prices, the shipped ones, each account's billing mode and the unpriced models —;
// `set --file <json>` saves the fields the file names (`prices`, `accounts`), each whole — an admin's POST
// /ui/api/usage/pricing —, and `--reprice` lets it reprice spend already kept. The daemon checks the file.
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
