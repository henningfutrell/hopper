// The refresh of a shared index (issue #3456 part 4, design.md "Shared tools attached to jobs"). Pure. An MCP server such as
// SpannerCG answers from an index of repositories a team keeps outside the hopper. An index refresh names a server of the MCP
// registry and a repository: after a new commit on the repository's landing branch, the hopper runs the refresh command on a
// fresh checkout of that commit, in a new sandbox of a template, with no job and with credentials of its own. Its runs are
// scheduled runs, as a step schedule's (step-schedules.ts), under a name of their own.
import { mcpEnvProblem, type McpEnv } from './mcp-env.ts';
import { commandNeeds } from './mcp-presets.ts';
import { attachedMcpServers, allowedMcpServers, type McpRegistryAt, type McpRegistrySettings, type McpServer } from './mcp-registry.ts';
import { STEP_SCHEDULE_TIMEOUT_MAX_S, type ScheduledRun, type StepScheduleGrant } from './step-schedules.ts';
import { isSharedSecret } from './vault.ts';

/** What a person saves. `scip`: SCIP artifacts, paths in the checkout, each added to the command as `--scip <path>`. */
export interface IndexRefreshFields {
  server: string;
  /** `owner/name`, in lowercase. */
  repo: string;
  /** Off: no new commit starts a refresh; a person still can. */
  on: boolean;
  /** The sandbox template its runs' boxes are made from: it holds the command, and gives the vault secrets `env` names. */
  template: string;
  /** A shell command, run in the root of the checkout. */
  command: string;
  scip: string[];
  /** The command's variables, as a stdio server's: the writer's credentials, never the ones jobs get. */
  env: McpEnv;
  timeoutSeconds: number;
}
export interface IndexRefresh extends IndexRefreshFields {
  savedBy: string; savedAt: string;
  /** A person's vault grant: its runs get the vault secrets `env` names. A save that changes what runs takes it back. */
  grant?: StepScheduleGrant;
}

/** A field left out keeps its value, or, for a new refresh, gets its default. */
export type IndexRefreshPatch = Pick<IndexRefreshFields, 'server' | 'repo'> & { [K in Exclude<keyof IndexRefreshFields, 'server' | 'repo'>]?: IndexRefreshFields[K] | undefined };

/** A refresh as the routes answer it. */
export interface IndexRefreshView extends IndexRefresh {
  /** Why no run can start now: the template is not ready, no vault grant, the server is gone. */
  waits?: string;
  /** The landing branch's newest commit, as last read; or why it could not be read. */
  landing?: { commit: string; at: string } | { problem: string; at: string };
  /** The commit of the newest run that succeeded, and when it ended. Absent: the hopper indexed none. */
  indexed?: { commit: string; at: string };
  /** The landing branch is at another commit than the indexed one. */
  stale: boolean;
  lastRun?: ScheduledRun;
}
export interface IndexRefreshRunsView { refresh: IndexRefreshView; runs: (ScheduledRun & { log: string })[] }

export const INDEX_REFRESH_TIMEOUT_S = 1800;
/** A run a stopped hopper cut short is started again for the same commit, up to this many runs in all. */
export const INDEX_REFRESH_TRIES = 3;
const PREFIX = 'refresh:';
const REPO = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

/** The name its scheduled runs and its vault grant go by: no step schedule's, as those hold no `:`. */
export const indexRefreshKey = (server: string, repo: string): string => `${PREFIX}${server}:${repo.toLowerCase()}`;
export const isIndexRefreshKey = (schedule: string): boolean => schedule.startsWith(PREFIX);

/** A new refresh's variables: the server's plain values. Its secrets are the reader's, so they are never copied. */
export const refreshEnvOf = (s: McpServer | undefined): McpEnv =>
  Object.fromEntries(Object.entries(s?.type === 'stdio' ? s.env ?? {} : {}).filter(([, v]) => 'value' in v));

const isSpannercg = (s: McpServer | undefined): boolean => s?.type === 'stdio' && commandNeeds(s.command) !== undefined;

/** `patch` over the refresh as kept, or over the defaults. */
export function indexRefreshFields(patch: IndexRefreshPatch, was: IndexRefreshFields | undefined, server: McpServer | undefined): IndexRefreshFields {
  return {
    server: patch.server, repo: patch.repo.toLowerCase(), on: patch.on ?? was?.on ?? true,
    template: patch.template ?? was?.template ?? '', command: patch.command ?? was?.command ?? (isSpannercg(server) ? 'spannercg sync' : ''),
    scip: patch.scip ?? was?.scip ?? [], env: patch.env ?? was?.env ?? refreshEnvOf(server), timeoutSeconds: patch.timeoutSeconds ?? was?.timeoutSeconds ?? INDEX_REFRESH_TIMEOUT_S,
  };
}

/** The vault secrets its runs need, once each. */
export const refreshSecrets = (env: McpEnv): string[] => [...new Set(Object.values(env).flatMap((v) => ('secret' in v ? [v.secret] : 'file' in v ? [v.file] : [])))].sort();

/** Why the fields cannot be saved; undefined: they can. */
export function indexRefreshProblem(f: IndexRefreshFields): string | undefined {
  if (!REPO.test(f.repo)) return 'repo: owner/name';
  if (f.template.trim() === '') return 'template: name the sandbox template that holds the refresh command';
  if (f.command.trim() === '') return 'command: give the command that refreshes the index';
  const path = f.scip.find((p) => p === '' || p.startsWith('/') || p.startsWith('-') || p.split('/').includes('..'));
  if (path !== undefined) return `scip: a path in the checkout, not ${JSON.stringify(path)}`;
  if (!Number.isInteger(f.timeoutSeconds) || f.timeoutSeconds < 1 || f.timeoutSeconds > STEP_SCHEDULE_TIMEOUT_MAX_S) return `timeout: whole seconds, 1 to ${STEP_SCHEDULE_TIMEOUT_MAX_S}`;
  const shared = refreshSecrets(f.env).find(isSharedSecret);
  if (shared) return `env: ${shared} is a shared secret: a run with no job gets only the user's own vault secrets`;
  return mcpEnvProblem(f.env);
}

/** Whether a save changes what runs with the vault secrets: then a person grants it again. */
export const changesRefresh = (a: IndexRefreshFields, b: IndexRefreshFields): boolean =>
  JSON.stringify([a.template, a.command, a.scip, a.env]) !== JSON.stringify([b.template, b.command, b.scip, b.env]);

const quote = (s: string): string => `'${s.replaceAll('\'', '\'\\\'\'')}'`;

/** The command its box runs: the variables, a secret read from the box's own files, then the command. No secret's value is in it. */
export function refreshCommand(f: Pick<IndexRefreshFields, 'command' | 'scip' | 'env'>): string {
  const vars = Object.entries(f.env).map(([n, v]) => ('value' in v ? `${n}=${quote(v.value)}; export ${n}`
    : 'file' in v ? `${n}="$HOPPER_SECRETS_DIR"/${quote(v.file)}; export ${n}` : `${n}=$("$HOPPER_SECRET" get ${quote(v.secret)}) || exit 125; export ${n}`));
  return [...vars, [f.command, ...f.scip.map((p) => `--scip ${quote(p)}`)].join(' ')].join('\n');
}

/**
 * The claim's name for a run of commit `tip`, or undefined when none is due. `runs`: the refresh's runs, newest first. A
 * commit runs once, however often it is seen: again only after another commit, or when a stopped hopper cut its run short.
 * Two hoppers that see the same runs make the same name, so the database keeps one.
 */
export function refreshDue(tip: string, runs: readonly ScheduledRun[]): string | undefined {
  const newest = runs[0];
  if (!newest) return tip;
  if (newest.endedAt === undefined) return undefined;
  const other = runs.findIndex((r) => r.commit !== tip), same = other === -1 ? runs : runs.slice(0, other);
  if (same.length >= INDEX_REFRESH_TRIES || same.some((r) => r.outcome !== 'interrupted')) return undefined;
  return `${tip} after ${newest.id}`;
}

/** The commit the index is at, from its runs, newest first. */
export function indexedOf(runs: readonly ScheduledRun[]): { commit: string; at: string } | undefined {
  const r = runs.find((x) => x.outcome === 'succeeded' && x.commit !== undefined);
  return r ? { commit: r.commit!, at: r.endedAt! } : undefined;
}

/**
 * The servers of the work at `at` that answer from a shared index: SpannerCG, and each one with a refresh. `registryOn`: the
 * `mcpRegistry` control is on, so every allowed server is the job's; else only the attached ones.
 */
export function indexServersOf(s: McpRegistrySettings, refreshes: readonly IndexRefresh[], at: McpRegistryAt, registryOn: boolean): string[] {
  return (registryOn ? allowedMcpServers(s, at).servers : attachedMcpServers(s, at)).filter((n) => isSpannercg(s.servers[n]) || refreshes.some((r) => r.server === n));
}

/** What a job is told of its shared indexes; '' with none. `indexed`: a server's newest indexed commit of the job's repository. */
export function freshnessNote(servers: readonly string[], repo: string | undefined, indexed: (server: string) => { commit: string; at: string } | undefined): string {
  if (servers.length === 0) return '';
  const known = servers.flatMap((s) => { const i = indexed(s); return i ? [` ${s} has ${repo} at commit ${i.commit.slice(0, 12)}, indexed ${i.at}.`] : []; }).join('');
  return `[hopper shared index] These MCP servers, when you have them, answer from a shared index of repositories: ${servers.join(', ')}. The index shows the last indexed commit of each repository. It does not show your work tree, your branch or your uncommitted changes.${known} For a file you changed, or a commit newer than the index, read the file itself.`;
}
