// Usage attribution from the command line (issue #3021 part 2, design.md "Usage attribution"): `hopper usage attribution`
// reads GET /api/usage/attribution — the projects, whether item labels count, and each project the ledger attributes spend
// to —; `set --file <json>` saves the fields the file names (`projects`, `labels`), each whole — an admin's POST
// /ui/api/usage/attribution. The daemon checks the file.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';
import { fileBody } from './cli-operator-model-routing.ts';

export const USAGE_ATTRIBUTION_USAGE = `  hopper usage attribution                           the projects spend is attributed to, whether item labels count, and
                                                     each project the ledger attributes spend to
  hopper usage attribution set --file <json>         change the fields the file names (projects, labels), each whole`;

const LINE = 'usage attribution [set --file <json>]';

export function usageAttributionCall(args: string[]): Call {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, strict: true, options: { file: { type: 'string' } } });
  } catch {
    throw usage(LINE);
  }
  const { values: v, positionals: [what, verb, ...extra] } = parsed;
  if (what !== 'attribution' || extra.length > 0) throw usage(LINE);
  if (verb === undefined && v.file === undefined) return { role: 'viewer', path: '/api/usage/attribution' };
  if (verb !== 'set' || v.file === undefined) throw usage(LINE);
  const file = v.file;
  return { role: 'admin', path: '/ui/api/usage/attribution', body: async () => fileBody(file) };
}
