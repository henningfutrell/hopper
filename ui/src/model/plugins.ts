// The Plugins view's model (design.md "Settled in slice 7"): an instance's state as GET /api/plugins
// reports it, the input each option gets (a choice where the plugin lists the values, issue #151), the whole options object one Save sends, and the name an
// added instance gets.
import type { InstanceStatus, ListRole, OptionChoice, PluginsEdit, PluginsReport, Role, SelectableRole } from '../../../src/domain/types.ts';

export interface OptionSchema {
  type?: string;
  enum?: unknown[];
  default?: unknown;
  description?: string;
  items?: { type?: string };
  /** `.meta({ commandBearing: true })`: names a program, its arguments, a directory, an executed file or where a credential goes; edited like any option (issue #198). */
  commandBearing?: boolean;
  /** `.meta({ machine: true })` (issue #174): a machine, picked from the configured ones; always set. */
  machine?: boolean;
}
export interface OptionsSchema { type?: string; properties?: Record<string, OptionSchema> }

/** What the form holds for one option, as typed: a string, or a boolean for a checkbox. */
export type Draft = Record<string, string | boolean>;

export type FieldKind = 'boolean' | 'enum' | 'choice' | 'number' | 'string' | 'lines' | 'json';

const isStringList = (p: OptionSchema) => p.type === 'array' && p.items?.type === 'string';

/** `choices`: the values the plugin listed for this option; any makes it a choice, never a typed value. */
export function fieldKind(p: OptionSchema, choices?: OptionChoice[]): FieldKind {
  if (p.machine) return 'choice';
  if (choices?.length) return 'choice';
  if (p.type === 'boolean') return 'boolean';
  if (Array.isArray(p.enum)) return 'enum';
  if (p.type === 'number' || p.type === 'integer') return 'number';
  if (p.type === 'string') return 'string';
  return isStringList(p) ? 'lines' : 'json';
}

/** An option's value as the form shows it. */
export function shown(p: OptionSchema, v: unknown): string {
  if (v === undefined) return '';
  if (isStringList(p) && Array.isArray(v)) return v.join('\n');
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/** Drafts over the configured options; unknown keys exactly as configured. Throws on bad JSON. */
export function collectOptions(current: Record<string, unknown>, schema: OptionsSchema | undefined, draft: Draft): Record<string, unknown> {
  const props = schema?.properties ?? {};
  const out: Record<string, unknown> = Object.fromEntries(Object.entries(current).filter(([k]) => !(k in props)));
  for (const [k, p] of Object.entries(props)) {
    if (!(k in draft)) {
      if (k in current) out[k] = current[k];
      continue;
    }
    const raw = draft[k];
    if (raw === '' || raw === undefined) continue;
    const kind = fieldKind(p);
    if (kind === 'boolean') out[k] = raw === true;
    else if (kind === 'number') out[k] = Number(raw);
    else if (kind === 'string' || kind === 'enum' || kind === 'choice') out[k] = raw;
    else if (kind === 'lines') out[k] = String(raw).split('\n').map((l) => l.trim()).filter(Boolean);
    else {
      try { out[k] = JSON.parse(String(raw)); } catch { throw new Error(`${k}: not valid JSON`); }
    }
  }
  return out;
}

/** A plugin's machine options (issue #174): each names a configured machine, picked, never typed. */
export function machineOptions(schema: OptionsSchema | undefined): string[] {
  return Object.entries(schema?.properties ?? {}).filter(([, p]) => p.machine === true).map(([k]) => k);
}

/** The list roles' instances, by their key in GET /api/plugins: every one follows the plugins config live (issue #356). */
const LIVE = {
  executor: 'executors', 'job-source': 'jobSources', 'machine-source': 'machines', 'usage-source': 'usageSources', notifier: 'notifiers', 'vault-backend': 'vaultBackends', monitor: 'monitors', 'browser-driver': 'browserDrivers', gateway: 'gateways', policy: 'policies', advisor: 'advisors', 'ui-check': 'uiChecks', 'signal-format': 'signalFormats', 'change-classifier': 'changeClassifiers',
} as const satisfies Partial<Record<Role, keyof PluginsReport>>;

export const SELECTABLE: readonly SelectableRole[] = ['router', 'queue-sorter', 'memory-backend', 'taxonomy'];
export const isSelectable = (role: Role): role is SelectableRole => (SELECTABLE as readonly Role[]).includes(role);

export const LIST: readonly ListRole[] = ['escalation-level', 'executor', 'job-source', 'machine-source', 'usage-source', 'notifier', 'vault-backend', 'monitor', 'browser-driver', 'gateway', 'policy', 'advisor', 'ui-check', 'signal-format', 'change-classifier'];
export const isListRole = (role: Role): role is ListRole => (LIST as readonly Role[]).includes(role);

const ONE: Record<ListRole, string> = { 'escalation-level': 'an escalation level', executor: 'an executor', 'job-source': 'a job source', 'machine-source': 'a machine', 'usage-source': 'a usage source', notifier: 'a notifier', 'vault-backend': 'a vault backend', monitor: 'a monitor', 'browser-driver': 'a browser driver', gateway: 'a gateway', policy: 'a policy', advisor: 'an advisor', 'ui-check': 'a UI check', 'signal-format': 'a Signal format', 'change-classifier': 'a change classifier' };

/** The name an added instance gets — what was typed, else the plugin id — and why it cannot have it. */
export function newInstance(report: PluginsReport, role: ListRole, plugin: string, typed: string): { name: string; problem?: string } {
  const name = typed.trim() || plugin;
  const taken = report.instances.some((i) => i.role === role && i.instance.name === name);
  return taken ? { name, problem: `${ONE[role]} is already named ${name}` } : { name };
}

export interface InstanceState {
  tone: 'ok' | 'warn' | 'bad';
  label: string;
  reason?: string;
  detection?: { status: string; reason?: string };
}

/**
 * A part that runs claude and names no machine (issue #442): needing one, it is flagged with the plain
 * reason; one whose machine cannot run it now (offline, issue #482) cannot run, with why and how to fix it;
 * else its state, with the machine it runs on said.
 */
function onMachine(st: InstanceState, machine: InstanceStatus['machine']): InstanceState {
  if (!machine || st.label === 'cannot run') return st;
  if (machine.needsMachine) return { ...st, tone: 'bad', label: 'needs a machine', reason: machine.note };
  if (machine.cannotRun) return { ...st, tone: 'bad', label: 'cannot run', reason: machine.note };
  return st.reason ? st : { ...st, reason: machine.note };
}

export function instanceState(report: PluginsReport, role: Role, name: string): InstanceState {
  const key = (LIVE as Partial<Record<Role, (typeof LIVE)[keyof typeof LIVE]>>)[role];
  if (key) {
    // Live (issues #74, #142, #356): what the plugins config names is what runs, once the reload after an edit is done.
    const s = report[key].instances.find((i) => i.instance.name === name);
    if (!s) return { tone: 'warn', label: 'applying' };
    const base = { ...(s.reason ? { reason: s.reason } : {}), detection: s.detection };
    return onMachine(s.active === null ? { tone: 'bad', label: 'cannot run', ...base } : { tone: 'ok', label: 'active', ...base }, s.machine);
  }
  if (role === 'escalation-level') {
    // A live role: an edit applies before the report comes back, so a level not in it is still loading.
    const l = report.escalationLevels.find((x) => x.instance.name === name);
    if (!l) return { tone: 'warn', label: 'loading' };
    const base = { ...(l.reason ? { reason: l.reason } : {}), detection: l.detection };
    return onMachine(l.active === null ? { tone: 'bad', label: 'cannot run', ...base } : { tone: 'ok', label: 'active', ...base }, l.machine);
  }
  const s = role === 'router' ? report.router : role === 'memory-backend' ? report.memoryBackend : role === 'taxonomy' ? report.taxonomy : report.queueSorter;
  if (s.instance.name !== name) return { tone: 'warn', label: 'applying' };
  const base = { ...(s.reason ? { reason: s.reason } : {}), ...(s.detection ? { detection: s.detection } : {}) };
  if (s.active === null) return { tone: 'bad', label: 'cannot run', ...base };
  return s.fallback ? { tone: 'warn', label: `fallback: ${s.active}`, ...base } : { tone: 'ok', label: 'active', ...base };
}

/** What a saved plugins edit says (issue #356): it applied when saved, no restart; when, if the hopper says. */
export function appliedMessage(done: string, loadedAt: string | undefined): string {
  return loadedAt ? `${done}: applied at ${new Date(loadedAt).toLocaleTimeString()}` : `${done}: applied`;
}

export const ROLE_TITLES: Record<Role, string> = {
  router: 'Router', 'queue-sorter': 'Queue sorter', 'escalation-level': 'Escalation levels', executor: 'Executors',
  'job-source': 'Job sources', 'machine-source': 'Machine sources', 'usage-source': 'Usage sources', notifier: 'Notifiers', 'vault-backend': 'Vault backends', 'memory-backend': 'Memory backend', monitor: 'Monitors', 'browser-driver': 'Browser drivers', gateway: 'Gateways', policy: 'Policies', taxonomy: 'Behavior taxonomy', advisor: 'Advisors', 'ui-check': 'UI checks', 'signal-format': 'Signal formats', 'change-classifier': 'Change classifiers',
};

/** A role's title (issue #3294): the behavior taxonomy's the hopper runs on, else the built-in one (a report from a build before). */
export const roleTitle = (report: PluginsReport | undefined, role: Role): string =>
  report?.taxonomy?.taxonomy.roles.find((r) => r.id === role)?.title ?? ROLE_TITLES[role];

/** Whether the behavior taxonomy leaves `role` out (issue #3294 part 4): none of its instances run. No report yet: no. */
export const roleOff = (report: PluginsReport | undefined, role: Role): boolean =>
  report?.taxonomy !== undefined && !report.taxonomy.taxonomy.roles.some((r) => r.id === role);

/**
 * A shipped plugin as the Plugins view's switch shows it (issue #142; owner decision: users never edit
 * the plugins config). `blocked`: why a click cannot change it here.
 */
export interface ShippedPlugin { id: string; role: ListRole; describe: string; enabled: boolean; instances: string[]; blocked?: string; found?: string }

/**
 * The built-in plugins of the list roles, machines left out (they are attached in the Machines view) and
 * escalation levels too (issue #444: edited in Question gates alone).
 */
export function shippedPlugins(report: PluginsReport): ShippedPlugin[] {
  return report.plugins.flatMap((p): ShippedPlugin[] => {
    if (!p.builtin || !isListRole(p.role) || p.role === 'machine-source' || p.role === 'escalation-level') return [];
    const instances = report.instances.filter((i) => i.role === p.role && i.instance.plugin === p.id).map((i) => i.instance.name);
    const enabled = instances.length > 0;
    const blocked = enabled
      ? (instances.length > 1 ? `${instances.length} instances: remove them below` : undefined)
      : p.detection.status !== 'available'
        ? (p.detection.reason ?? p.detection.status)
        : machineOptions(p.options as OptionsSchema).length
          ? `runs on a machine: add it under ${roleTitle(report, p.role)}, picking the machine`
          : newInstance(report, p.role, p.id, '').problem;
    // What detection found on the hopper's host: a CLI's path, its version (issue #3467).
    const found = p.detection.status === 'available' ? p.detection.detail : undefined;
    return [{ id: p.id, role: p.role, describe: p.describe, enabled, instances, ...(blocked ? { blocked } : {}), ...(found ? { found } : {}) }];
  });
}

/** What flipping the switch sends: add one instance under the plugin's id, or remove its one instance; null when blocked. */
export function toggleEdit(report: PluginsReport, p: ShippedPlugin): Extract<PluginsEdit, { action: 'add' | 'remove' }> | null {
  if (p.blocked) return null;
  const version = report.config.version;
  return p.enabled
    ? { action: 'remove', role: p.role, name: p.instances[0]!, version }
    : { action: 'add', role: p.role, plugin: p.id, name: p.id, version };
}

/**
 * A custom plugin as the Plugins view lists it (issue #3231): the version its instances run, and whether this hopper runs
 * its contract as it is (`contract N`) or in compatibility mode (`reason` says why). A plugin it cannot run is refused,
 * shown with the load errors.
 */
export interface CustomPlugin { id: string; role: Role; path?: string; version: string; mode: string; tone: 'ok' | 'warn'; reason?: string }

export function customPlugins(report: PluginsReport): CustomPlugin[] {
  return report.plugins.filter((p) => !p.builtin).map((p) => {
    const base = { id: p.id, role: p.role, ...(p.path ? { path: p.path } : {}), version: p.version ?? 'no version' };
    return p.compatibility.status === 'current'
      ? { ...base, mode: `contract ${p.contract}`, tone: 'ok' as const }
      : { ...base, mode: 'compatibility mode', tone: 'warn' as const, reason: p.compatibility.reason };
  });
}

/** The Plugins view's filter (issue #3505): a role tab, `all` or one role, and a search, case ignored. */
export interface PluginFilter { role: Role | 'all'; query: string }

/** Whether a block or a plugin of `role` shows under the filter: its role is the tab's, and one of its words holds the search. */
export function pluginShown(f: PluginFilter, role: Role, ...words: (string | undefined)[]): boolean {
  if (f.role !== 'all' && f.role !== role) return false;
  const q = f.query.trim().toLowerCase();
  return q === '' || words.some((w) => w?.toLowerCase().includes(q));
}

/** The words a role's block is found by: its title, its instances' names and plugins, and the plugins the hopper has for it. */
export const roleWords = (report: PluginsReport, role: Role): string[] => [
  roleTitle(report, role),
  ...report.instances.filter((i) => i.role === role).flatMap((i) => [i.instance.name, i.instance.plugin]),
  ...report.plugins.filter((p) => p.role === role).flatMap((p) => [p.id, p.describe]),
];

/** The role tabs (issue #3505): each role the report names, in its order, with its title and how many instances it has. */
export const roleTabs = (report: PluginsReport): { role: Role; title: string; count: number }[] =>
  report.roles.map((role) => ({ role, title: roleTitle(report, role), count: report.instances.filter((i) => i.role === role).length }));
