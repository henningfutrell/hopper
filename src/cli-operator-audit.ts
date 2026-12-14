// The agent-call audit from the command line (issue #3322, design.md "The agent-call audit"): `hopper audit calls` lists the
// agent-call records with the same filters and pages as the UI's audit view and GET /api/agent-calls; `hopper audit show <id>`
// prints one record with its dialogue as turns, from GET /api/agent-calls/:id. `hopper audit reads` lists the audit read log
// (issue #3323, design.md "The audit read log") with the same filters as the view's Reads tab and GET /api/audit-reads. Each
// is a read the read log records, `via` `cli`.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';

export const AUDIT_USAGE = `  hopper audit calls [--caller <subsystem>] [--callee <harness|provider|model>] [--class job|supporting] [--project <p>]
                     [--repo <owner/name>] [--job <id>] [--issue <owner/name#N>] [--outcome <outcome>] [--since <time>]
                     [--until <time>] [--search <words>] [--cursor <next>] [--limit <n>]
                                                     the agent-call records of every part of the hopper, newest first, a page
                                                     at a time: next is the --cursor of the next page
  hopper audit show <id>                             one agent-call record with its dialogue as turns
  hopper audit reads [--reader <name|token|grant>] [--record <id>] [--job <id>] [--kind <kind>] [--since <time>]
                     [--until <time>] [--cursor <next>] [--limit <n>]
                                                     the audit read log: each read of the audit, a transcript or a transcript
                                                     archive, and of this log, newest first`;

const USE = 'audit calls [--caller ...] [--callee ...] [--class ...] [--project ...] [--repo ...] [--job ...] [--issue ...] [--outcome ...] [--since ...] [--until ...] [--search ...] [--cursor ...] [--limit ...] | audit show <id> | audit reads [--reader ...] [--record ...] [--job ...] [--kind ...] [--since ...] [--until ...] [--cursor ...] [--limit ...]';
/** Each option and the query parameter it is. */
const FILTERS = { caller: 'caller', callee: 'callee', class: 'class', project: 'project', repo: 'repo', job: 'job', issue: 'issue', outcome: 'outcome', since: 'since', until: 'until', search: 'q', cursor: 'cursor', limit: 'limit' } as const;
/** The read log's options, each its query parameter. */
const READ_FILTERS = { reader: 'reader', record: 'record', job: 'job', kind: 'kind', since: 'since', until: 'until', cursor: 'cursor', limit: 'limit' } as const;

/** The query string of the options `filters` names; one it does not name is the usage. */
function queryOf(values: Record<string, unknown>, filters: Record<string, string>): string {
  const query = new URLSearchParams();
  for (const k of Object.keys(values)) if (!(k in filters)) throw usage(USE);
  for (const [option, param] of Object.entries(filters)) {
    const v = values[option];
    if (typeof v === 'string') query.set(param, v);
  }
  const q = query.toString();
  return q ? `?${q}` : '';
}

export function auditCall(args: string[]): Call {
  const names = [...new Set([...Object.keys(FILTERS), ...Object.keys(READ_FILTERS)])];
  const options = Object.fromEntries(names.map((k) => [k, { type: 'string' as const }]));
  let parsed: ReturnType<typeof parseArgs<{ args: string[]; allowPositionals: true; options: typeof options }>>;
  try { parsed = parseArgs({ args, allowPositionals: true, options }); } catch { throw usage(USE); }
  const { values, positionals } = parsed;
  const [sub, id, ...extra] = positionals;
  if (sub === 'show' && id && extra.length === 0 && Object.keys(values).length === 0) return { role: 'admin', path: `/api/agent-calls/${encodeURIComponent(id)}` };
  if (id !== undefined) throw usage(USE);
  if (sub === 'calls') return { role: 'admin', path: `/api/agent-calls${queryOf(values, FILTERS)}` };
  if (sub === 'reads') return { role: 'admin', path: `/api/audit-reads${queryOf(values, READ_FILTERS)}` };
  throw usage(USE);
}
