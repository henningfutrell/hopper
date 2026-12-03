// Usage pull from the command line (issue #3076, design.md "Usage pull"): `hopper usage stats` reads GET /api/usage/stats and
// `hopper usage pull` GET /api/usage/pull, with the same filters, range and paging. The CLI reads the JSON and prints it as
// `json`, `ndjson`, `csv` (by the daemon's own CSV and NDJSON code, so both say the same) or a `table` (the default on a
// terminal; `json` otherwise). `usage pull --follow` pulls again after the watermark each `--interval` seconds (default the pull's `followSeconds`,
// Settings → Usage pull)
// until stopped. The daemon checks every value and answers 400 for a bad one.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';
import { ndjson, PULL_COLUMNS, USAGE_DIMENSIONS, usagePullCsv, usageStatsCells, usageStatsCsv, type UsagePullView, type UsageStatsView } from './domain/usage-stats.ts';

const FILTER_LINE = '[--user <u>] [--project <p>] [--repository <owner/name>] [--job <id>] [--machine <m>] [--harness <h>] [--model <m>] [--provider <p>] [--account <a>] [--status ok|error]';
const STATS_LINE = `usage stats [--range hour|day|week|month | --from <time> [--to <time>]] [--grain minute|hour|day|week|month] [--group-by <dims>] [--metrics <sets>] ${FILTER_LINE} [--limit <n>] [--cursor <c>] [--format json|ndjson|csv|table]`;
const PULL_LINE = `usage pull [--after <watermark>] [--from <time>] [--to <time>] ${FILTER_LINE} [--limit <n>] [--format json|ndjson|csv|table] [--follow [--interval <s>]]`;

export const USAGE_PULL_USAGE = `  hopper usage stats [--range hour|day|week|month | --from <time> [--to <time>]] [--grain minute|hour|day|week|month]
                     [--group-by <dims>] [--metrics tokens,requests,latency,errors,cache,cost] [filters] [--limit <n>] [--cursor <c>]
                     [--format json|ndjson|csv|table]
                                                     the usage stats: token counts, calls, turns, jobs, latency percentiles, error,
                                                     retry and cache hit rates and cost of the usage events, per time bucket and
                                                     group; dims: user, project, repository, job, machine, harness, model,
                                                     provider, account, status; counts only
  hopper usage pull [--after <watermark>] [--from <time>] [--to <time>] [filters] [--limit <n>]
                    [--format json|ndjson|csv|table] [--follow [--interval <s>]]
                                                     the usage events in the order kept, after a watermark: give the watermark it
                                                     answers to the next pull; --follow pulls again until stopped (each
                                                     followSeconds of Settings → Usage pull); counts only
                     filters: ${FILTER_LINE}`;

const FORMATS = ['json', 'ndjson', 'csv', 'table'] as const;
type Format = (typeof FORMATS)[number];
const str = { type: 'string' } as const;

/** Cells as columns of a padded table, a header line first. */
export function table(header: readonly string[], rows: readonly unknown[][]): string {
  const cells = [header.map(String), ...rows.map((r) => r.map((v) => (v === undefined || v === null ? '' : typeof v === 'number' && !Number.isInteger(v) ? v.toFixed(4) : String(v))))];
  const widths = header.map((_, i) => Math.max(...cells.map((r) => r[i]!.length)));
  return cells.map((r) => r.map((c, i) => c.padEnd(widths[i]!)).join('  ').trimEnd()).join('\n') + '\n';
}

function parse(args: string[], line: string, extra: Record<string, { type: 'string' | 'boolean' }>): Record<string, string | boolean | undefined> {
  try {
    return parseArgs({ args: args.slice(1), allowPositionals: false, strict: true, options: { ...Object.fromEntries(USAGE_DIMENSIONS.map((d) => [d, str])), from: str, to: str, limit: str, format: str, ...extra } }).values;
  } catch {
    throw usage(line);
  }
}

function formatOf(v: string | boolean | undefined, line: string): Format {
  if (v === undefined) return process.stdout.isTTY ? 'table' : 'json';
  if (!(FORMATS as readonly unknown[]).includes(v)) throw usage(line);
  return v as Format;
}

const query = (v: Record<string, string | boolean | undefined>, keys: readonly [string, string][]): URLSearchParams => {
  const p = new URLSearchParams();
  for (const [opt, param] of keys) if (typeof v[opt] === 'string') p.set(param, v[opt]);
  return p;
};
const dims = USAGE_DIMENSIONS.map((d) => [d, d] as [string, string]);

/** `hopper usage stats …`: GET /api/usage/stats, printed in the format asked for. */
export function usageStatsCall(args: string[]): Call {
  const v = parse(args, STATS_LINE, { range: str, grain: str, 'group-by': str, metrics: str, cursor: str });
  const format = formatOf(v.format, STATS_LINE);
  const p = query(v, [['range', 'range'], ['from', 'from'], ['to', 'to'], ['grain', 'grain'], ['group-by', 'groupBy'], ['metrics', 'metrics'], ...dims, ['limit', 'limit'], ['cursor', 'cursor']]);
  const q = p.toString(), path = q ? `/api/usage/stats?${q}` : '/api/usage/stats';
  if (format === 'json') return { role: 'viewer', path };
  return { role: 'viewer', path, raw: true, pick: (a) => {
    const view = a as UsageStatsView;
    if (format === 'ndjson') return ndjson(view.rows);
    if (format === 'csv') return usageStatsCsv(view);
    const cells = usageStatsCells(view);
    return table(cells.header, cells.rows) + (view.next ? `next: --cursor ${view.next}\n` : '');
  } };
}

const TABLE_COLUMNS = ['seq', 'at', 'jobId', 'harness', 'model', 'input', 'output', 'cacheRead', 'cacheWrite', 'durationMs', 'status', 'costUsd'] as const satisfies readonly (typeof PULL_COLUMNS)[number][];

/** `hopper usage pull …`: GET /api/usage/pull, printed in the format asked for; with `--follow`, again after each watermark. */
export function usagePullCall(args: string[]): Call {
  const v = parse(args, PULL_LINE, { after: str, follow: { type: 'boolean' }, interval: str });
  const format = formatOf(v.format, PULL_LINE);
  if (v.interval !== undefined && (!v.follow || typeof v.interval !== 'string' || !/^\d+$/.test(v.interval) || Number(v.interval) < 1)) throw usage(PULL_LINE);
  const callAfter = (after: string | undefined, first: boolean): Call => {
    const p = query({ ...v, after }, [['after', 'after'], ['from', 'from'], ['to', 'to'], ...dims, ['limit', 'limit']]);
    const q = p.toString(), path = q ? `/api/usage/pull?${q}` : '/api/usage/pull';
    let seen: UsagePullView | undefined;
    const print = (view: UsagePullView): unknown => {
      if (format === 'json') return view;
      if (format === 'ndjson') return ndjson([...view.events, { watermark: view.watermark, more: view.more }]);
      if (format === 'csv') { const csv = usagePullCsv(view.events); return first ? csv : csv.slice(csv.indexOf('\n') + 1); }
      const rows = view.events.map((e) => TABLE_COLUMNS.map((c) => (e as unknown as Record<string, unknown>)[c]));
      return (rows.length || first ? table(TABLE_COLUMNS, rows) : '') + (v.follow ? '' : `watermark: ${view.watermark}${view.more ? ' (more)' : ''}\n`);
    };
    return {
      role: 'viewer', path, ...(format === 'json' ? {} : { raw: true }),
      pick: (a) => { seen = a as UsagePullView; return print(seen); },
      ...(v.follow ? { follow: { wait: () => (seen?.more ? 0 : (v.interval ? Number(v.interval) : seen?.followSeconds ?? 15) * 1000), next: () => callAfter(seen?.watermark ?? after, false) } } : {}),
    };
  };
  return callAfter(typeof v.after === 'string' ? v.after : undefined, true);
}
