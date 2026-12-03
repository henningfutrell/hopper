// The routing policy from the command line (issue #3020 part 2, design.md "Routing policy"): `hopper policy` reads both
// records (GET /api/routing-policy), `show org|user` one of them, and `dry-run` the policy that holds for the work it names
// (GET /api/routing-policy/dry-run), with a job's own rule (part 9). `org set` and `user set` save a record's whole rule list from a JSON file, `rollback`
// saves an earlier version as a new one, and `override grant|remove` widens the org layer for one user or repository —
// each the UI's POST /ui/api/routing-policy/*. The daemon checks each body, and refuses an org change by anyone but the
// hopper's admin.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { OperatorRefusal, usage, type Call } from './cli-operator-call.ts';

export const POLICY_USAGE = `  hopper policy [show [org|user]]                    the routing policy: the org record (the org and project rules, the
                                                     overrides) and your user record, each with its versions
  hopper policy dry-run [--repo <owner/name>] [--labels <a,b>] [--title <text>] [--kind code|research|proposal|tend]
                        [--executor <name>] [--model <model>] [--routing-policy <json>]
                                                     which model and rules a job of that work would get, with the job's own
                                                     rule as a direct job takes it (--routing-policy); changes nothing
  hopper policy org|user set --file <json>           save the record's whole rule list (a JSON list, or { "rules": [...] })
  hopper policy org|user rollback <version>          save an earlier version's rules as a new version
  hopper policy override grant <name> --user <id>|--repo <glob> --reason <text> --expires <ISO time> --widen <json>
                                                     widen the org layer's guardrails for one user or repository until it expires
  hopper policy override remove <name>               remove an override`;

const LINE = 'policy [show [org|user]] | policy dry-run [--repo <r>] [--labels <a,b>] [--title <t>] [--kind <k>] [--executor <e>] [--model <m>] [--routing-policy <json>] | policy org|user set --file <json> | policy org|user rollback <version> | policy override grant <name> --user <id>|--repo <glob> --reason <text> --expires <time> --widen <json> | policy override remove <name>';

const POLICY = '/api/routing-policy', AT = '/ui/api/routing-policy';
const DRY_RUN = ['repo', 'labels', 'title', 'kind', 'executor', 'model', 'routing-policy'] as const;

function jsonOf(text: string, what: string): unknown {
  try { return JSON.parse(text); } catch (e) { throw new OperatorRefusal(`${what}: not JSON (${(e as Error).message})`); }
}

function rulesOf(file: string): unknown {
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch (e) { throw new OperatorRefusal(`--file ${file}: ${(e as Error).message}`); }
  const v = jsonOf(text, `--file ${file}`);
  return Array.isArray(v) ? { rules: v } : v;
}

function parsed(args: string[]) {
  try {
    return parseArgs({ args, allowPositionals: true, strict: true, options: {
      file: { type: 'string' }, user: { type: 'string' }, reason: { type: 'string' }, expires: { type: 'string' }, widen: { type: 'string' },
      repo: { type: 'string' }, labels: { type: 'string' }, title: { type: 'string' }, kind: { type: 'string' }, executor: { type: 'string' }, model: { type: 'string' },
      'routing-policy': { type: 'string' },
    } });
  } catch {
    throw usage(LINE);
  }
}

export function policyCall(args: string[]): Call {
  const { values: v, positionals: [what, verb, arg, ...extra] } = parsed(args);
  const flags = Object.keys(v);
  if (extra.length > 0) throw usage(LINE);
  if (what === undefined || what === 'show') {
    if (flags.length > 0 || arg !== undefined) throw usage(LINE);
    if (verb === undefined) return { role: 'viewer', path: POLICY };
    if (verb !== 'org' && verb !== 'user') throw usage(LINE);
    return { role: 'viewer', path: POLICY, pick: (a) => (a as Record<'org' | 'user', unknown>)[verb] };
  }
  if (what === 'dry-run') {
    if (verb !== undefined || flags.some((f) => !(DRY_RUN as readonly string[]).includes(f))) throw usage(LINE);
    const q = new URLSearchParams();
    for (const k of DRY_RUN) if (v[k] !== undefined && k !== 'routing-policy') q.set(k, v[k]);
    const job = v['routing-policy'];
    if (job !== undefined) { jsonOf(job, '--routing-policy'); q.set('routingPolicy', job); }
    return { role: 'viewer', path: q.size > 0 ? `${POLICY}/dry-run?${q}` : `${POLICY}/dry-run` };
  }
  if (what === 'org' || what === 'user') {
    if (verb === 'set' && arg === undefined && v.file !== undefined && flags.length === 1) {
      const file = v.file;
      return { role: 'admin', path: `${AT}/${what}`, body: async () => rulesOf(file) };
    }
    if (verb === 'rollback' && arg !== undefined && /^[1-9]\d*$/.test(arg) && flags.length === 0) {
      const version = Number(arg);
      return { role: 'admin', path: `${AT}/${what}/rollback`, body: async () => ({ version }) };
    }
    throw usage(LINE);
  }
  if (what === 'override' && verb === 'remove' && arg !== undefined && flags.length === 0) {
    const name = arg;
    return { role: 'admin', path: `${AT}/overrides/remove`, body: async () => ({ name }) };
  }
  if (what === 'override' && verb === 'grant' && arg !== undefined) {
    const { user, repo, reason, expires, widen } = v;
    const allowed = ['user', 'repo', 'reason', 'expires', 'widen'];
    if ((user === undefined) === (repo === undefined) || !reason || !expires || widen === undefined || flags.some((f) => !allowed.includes(f))) throw usage(LINE);
    const name = arg;
    return {
      role: 'admin', path: `${AT}/overrides`,
      body: async () => ({ name, ...(user !== undefined ? { user } : { repo }), reason, expires, widen: jsonOf(widen, '--widen') }),
    };
  }
  throw usage(LINE);
}
