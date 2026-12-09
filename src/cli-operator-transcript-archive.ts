// A job's transcript archive from the operator CLI (issue #3320, design.md "Transcript archives"): the zip saved to a file,
// its manifest, or one entry read as turns — each the UI's own read. A day's archive of the supporting calls that named no
// job too, the admin's.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';

export const TRANSCRIPT_ARCHIVE_USAGE = `  hopper job transcript-archive <id> [--out <file>]  save the job's transcript archive, a zip (default: job-<id>-transcripts.zip here)
  hopper job transcript-archive <id> --list          its manifest: each entry's caller, callee, class, times, tokens and cost
  hopper job transcript-archive <id> --entry <path>  one entry read as turns, the newest first page
  hopper job transcript-archive --day <YYYY-MM-DD> [--out <file>]
                                                     save the day's archive of the supporting calls that named no job (admin)`;

const USE = 'job transcript-archive <id> [--out <file> | --list | --entry <path>] | --day <YYYY-MM-DD> [--out <file>]';

export function transcriptArchiveCall(args: string[]): Call {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { out: { type: 'string' }, list: { type: 'boolean' }, entry: { type: 'string' }, day: { type: 'string' } } });
  const [id, ...extra] = positionals;
  if (extra.length > 0) throw usage(USE);
  if (values.day !== undefined) {
    if (id !== undefined || values.list || values.entry !== undefined || !/^\d{4}-\d{2}-\d{2}$/.test(values.day)) throw usage(USE);
    return { role: 'admin', path: `/api/transcript-archives/daily/${values.day}`, save: values.out ?? `supporting-calls-${values.day}.zip` };
  }
  if (!id || [values.out !== undefined, values.list === true, values.entry !== undefined].filter(Boolean).length > 1) throw usage(USE);
  const at = `/ui/api/jobs/${encodeURIComponent(id)}/transcript-archive`;
  if (values.list) return { role: 'operator', path: at, body: async () => ({}) };
  if (values.entry !== undefined) { const path = values.entry; return { role: 'operator', path: at, body: async () => ({ path }) }; }
  return { role: 'operator', path: `/api/jobs/${encodeURIComponent(id)}/transcript-archive`, save: values.out ?? `job-${id}-transcripts.zip` };
}
