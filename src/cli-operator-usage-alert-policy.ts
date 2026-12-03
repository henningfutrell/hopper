// `hopper usage alerts policy` (issue #3023 part 26, design.md "Usage alerts"): the org layer of the usage alert rules.
// `policy [show [org|effective]]` reads GET /api/usage-alerts/policy; `policy set <file>` saves the org rules (a JSON list,
// or `{ "rules": [...], "actions": [...] }`; with no `actions` the org's actions stay as they are), POST
// /ui/api/usage-alerts/policy; `policy override grant|remove` grants or removes an alert override. Each change is the
// instance admin's only: the daemon checks each body and refuses anyone else, and an API token.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { OperatorRefusal, usage, type Call, type Getter } from './cli-operator-call.ts';

export const USAGE_ALERT_POLICY_USAGE = `  hopper usage alerts policy [show [org|effective]]  the org layer of the usage alert rules (its rules, the actions a rule
                                                     may take, the overrides) and the rules that apply to your jobs
  hopper usage alerts policy set <file>              save the org rules: a JSON list, or { "rules": [...], "actions": [...] }
  hopper usage alerts policy override grant <name> --rule <org rule id> --user <id> --reason <text> --expires <ISO time>
                                                     turn one org rule off for one user until it expires
  hopper usage alerts policy override remove <name>  remove an override`;

const LINE = 'usage alerts policy [show [org|effective]] | usage alerts policy set <file> | usage alerts policy override grant <name> --rule <id> --user <id> --reason <text> --expires <time> | usage alerts policy override remove <name>';
const POLICY = '/api/usage-alerts/policy', AT = '/ui/api/usage-alerts/policy';

async function policyBody(file: string, get: Getter): Promise<unknown> {
  let v: unknown;
  try { v = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new OperatorRefusal(`${file}: not JSON (${(e as Error).message})`); }
  const given = Array.isArray(v) ? { rules: v } : v;
  if (typeof given !== 'object' || given === null || !Array.isArray((given as { rules?: unknown }).rules)) throw new OperatorRefusal(`${file}: a JSON list of rules, or { "rules": [...] }`);
  if ((given as { actions?: unknown }).actions !== undefined) return given;
  const now = await get(POLICY) as { org?: { actions?: unknown } };
  return { ...given, actions: now.org?.actions };
}

/** `args`: the words after `usage alerts policy`. */
export function usageAlertPolicyCall(args: string[]): Call {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, strict: true, options: { rule: { type: 'string' }, user: { type: 'string' }, reason: { type: 'string' }, expires: { type: 'string' } } });
  } catch {
    throw usage(LINE);
  }
  const { values: v, positionals: [verb, what, name, ...extra] } = parsed;
  const flags = Object.keys(v).length > 0;
  if (extra.length > 0) throw usage(LINE);
  if (verb === undefined || verb === 'show') {
    if (flags || name !== undefined) throw usage(LINE);
    if (what === undefined) return { role: 'viewer', path: POLICY };
    if (what !== 'org' && what !== 'effective') throw usage(LINE);
    return { role: 'viewer', path: POLICY, pick: (a) => (a as Record<'org' | 'effective', unknown>)[what] };
  }
  if (verb === 'set' && what !== undefined && name === undefined && !flags) {
    return { role: 'admin', path: AT, body: (get) => policyBody(what, get) };
  }
  if (verb === 'override' && what === 'remove' && name !== undefined && !flags) {
    return { role: 'admin', path: `${AT}/overrides/remove`, body: async () => ({ name }) };
  }
  if (verb === 'override' && what === 'grant' && name !== undefined) {
    const { rule, user, reason, expires } = v;
    if (!rule || !user || !reason || !expires) throw usage(LINE);
    return { role: 'admin', path: `${AT}/overrides`, body: async () => ({ name, rule, user, reason, expires }) };
  }
  throw usage(LINE);
}
