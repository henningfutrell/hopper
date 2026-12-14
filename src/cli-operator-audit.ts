// The agent-call audit from the command line (issue #3322, design.md "The agent-call audit"): `hopper audit calls` lists the
// agent-call records with the same filters and pages as the UI's audit view and GET /api/agent-calls; `hopper audit show <id>`
// prints one record with its dialogue as turns, from GET /api/agent-calls/:id.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';

export const AUDIT_USAGE = `  hopper audit calls [--caller <subsystem>] [--callee <harness|provider|model>] [--class job|supporting] [--project <p>]
                     [--repo <owner/name>] [--job <id>] [--issue <owner/name#N>] [--outcome <outcome>] [--since <time>]
                     [--until <time>] [--search <words>] [--cursor <next>] [--limit <n>]
                                                     the agent-call records of every part of the hopper, newest first, a page
                                                     at a time: next is the --cursor of the next page
  hopper audit show <id>                             one agent-call record with its dialogue as turns`;

const USE = 'audit calls [--caller ...] [--callee ...] [--class ...] [--project ...] [--repo ...] [--job ...] [--issue ...] [--outcome ...] [--since ...] [--until ...] [--search ...] [--cursor ...] [--limit ...] | audit show <id>';
/** Each option and the query parameter it is. */
const FILTERS = { caller: 'caller', callee: 'callee', class: 'class', project: 'project', repo: 'repo', job: 'job', issue: 'issue', outcome: 'outcome', since: 'since', until: 'until', search: 'q', cursor: 'cursor', limit: 'limit' } as const;

export function auditCall(args: string[]): Call {
  const options = Object.fromEntries(Object.keys(FILTERS).map((k) => [k, { type: 'string' as const }]));
  let parsed: ReturnType<typeof parseArgs<{ args: string[]; allowPositionals: true; options: typeof options }>>;
  try { parsed = parseArgs({ args, allowPositionals: true, options }); } catch { throw usage(USE); }
  const { values, positionals } = parsed;
  const [sub, id, ...extra] = positionals;
  if (sub === 'show' && id && extra.length === 0 && Object.keys(values).length === 0) return { role: 'admin', path: `/api/agent-calls/${encodeURIComponent(id)}` };
  if (sub !== 'calls' || id !== undefined) throw usage(USE);
  const query = new URLSearchParams();
  for (const [option, param] of Object.entries(FILTERS)) {
    const v = values[option];
    if (typeof v === 'string') query.set(param, v);
  }
  const q = query.toString();
  return { role: 'admin', path: `/api/agent-calls${q ? `?${q}` : ''}` };
}
