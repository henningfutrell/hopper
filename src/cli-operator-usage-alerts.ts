// `hopper usage alerts` (issue #3023, design.md "Usage alerts"): the usage alerts, GET /api/usage/alerts; `ack <id>` and
// `snooze <id> --minutes <n>`, a person's POST /ui/api/usage-alerts/:id; `rules`, GET /api/usage-alerts/rules, and an
// admin's `rules set <file>`, the whole list as JSON, POST /ui/api/usage-alerts/rules. The daemon checks the rules.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { OperatorRefusal, usage, type Call } from './cli-operator-call.ts';

export const USAGE_ALERTS_USAGE = `  hopper usage alerts [--state open|snoozed|all] [--rule <id>] [--job <id>]
                                                     the usage alerts: a share of a budget the jobs reached, and more;
                                                     open and not snoozed by default
  hopper usage alerts ack <id>                       acknowledge an alert: it stays open until it clears
  hopper usage alerts snooze <id> --minutes <n>      leave it out of the open list for n minutes
  hopper usage alerts rules                          the usage alert rules
  hopper usage alerts rules set <file>               replace them with the JSON file's { "rules": [...] }`;

const LINE = 'usage alerts [--state open|snoozed|all] [--rule <id>] [--job <id>] | usage alerts ack <id> | usage alerts snooze <id> --minutes <n> | usage alerts rules [set <file>]';

export function usageAlertsCall(args: string[]): Call {
  let parsed;
  try {
    parsed = parseArgs({ args: args.slice(1), allowPositionals: true, strict: true, options: { state: { type: 'string' }, rule: { type: 'string' }, job: { type: 'string' }, minutes: { type: 'string' } } });
  } catch {
    throw usage(LINE);
  }
  const { values: v, positionals: [verb, id, ...rest] } = parsed;
  const filters = v.state !== undefined || v.rule !== undefined || v.job !== undefined;
  if (verb === undefined) {
    if (v.minutes !== undefined) throw usage(LINE);
    const p = new URLSearchParams();
    for (const k of ['state', 'rule', 'job'] as const) if (v[k] !== undefined) p.set(k, v[k]);
    const q = p.toString();
    return { role: 'viewer', path: q ? `/api/usage/alerts?${q}` : '/api/usage/alerts' };
  }
  if (filters) throw usage(LINE);
  if (verb === 'rules' && v.minutes === undefined) {
    if (id === undefined) return { role: 'viewer', path: '/api/usage-alerts/rules' };
    const file = rest[0];
    if (id !== 'set' || !file || rest.length > 1) throw usage(LINE);
    return {
      role: 'admin', path: '/ui/api/usage-alerts/rules',
      body: async () => {
        try { return JSON.parse(readFileSync(file, 'utf8')) as unknown; } catch (e) { throw new OperatorRefusal(`${file}: ${(e as Error).message}`); }
      },
    };
  }
  if (rest.length > 0 || !id) throw usage(LINE);
  const path = `/ui/api/usage-alerts/${encodeURIComponent(id)}`;
  if (verb === 'ack' && v.minutes === undefined) return { role: 'operator', path, body: async () => ({ action: 'acknowledge' }) };
  if (verb === 'snooze' && v.minutes !== undefined && /^\d+$/.test(v.minutes)) {
    const minutes = Number(v.minutes);
    return { role: 'operator', path, body: async () => ({ action: 'snooze', minutes }) };
  }
  throw usage(LINE);
}
