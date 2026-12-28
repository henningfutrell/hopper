// A UI edit of the plugins config (design.md "UI and mutation", issue #198): one instance's options —
// every one of them, command-bearing ones too —, the plugin filling a one-instance role, an instance of
// a list role added or removed, an escalation level moved, or the default escalation machine set. Each
// edit changes only that instance's part of the config record and is written against the version it was
// read at.
import type { ConfigRecords } from '../domain/ports.ts';
import type { ConfiguredInstance, Detection, InstanceSpec, ListRole, MachineDefaults, PluginsEdit, Role, RoutingEdit, RoutingRule } from '../domain/types.ts';
import { parseRoutingRules } from '../routing/index.ts';
import { duplicateJobSource } from './duplicates.ts';
import { machineOptions, optionsJsonSchema, parseOptions } from './options.ts';
import { PLUGINS, pluginsConfigProblem } from './plugins-config.ts';
import type { PluginDefinition } from './sdk.ts';

/** `herdr-required` (issue #3477): an executor of the edit needs herdr on a machine that has none. */
export type EditRefusal = { ok: false; code: 'invalid' | 'not_found' | 'conflict' | 'herdr-required'; error: string };
export type EditResult = { ok: true; changed: boolean } | EditRefusal;

export interface EditContext {
  config: ConfigRecords;
  /**
   * Jobs that need instance `name` of `role` — a machine (busy lanes there, waiting panes there) or an
   * executor (a job naming it that has not ended, issue #142): its removal is refused while any do.
   */
  inUse(role: Role, name: string): string[];
  /** Jobs not ended that are pinned to machine `name`: with those of `inUse`, its rename is refused while any are (issue #205). */
  pinned?(name: string): string[];
  /** What the plugins config (or the built-in instances, for a role with no section) names now. */
  configured: readonly ConfiguredInstance[];
  /** The default escalation machine the plugins config names now (issue #442). */
  escalationMachine?: string | undefined;
  find(id: string): { definition: PluginDefinition; detection: Detection } | undefined;
}

/** Where each role's instances live in the plugins config. */
const SECTIONS: Record<Role, { key: string; many: boolean }> = {
  router: { key: 'router', many: false },
  'queue-sorter': { key: 'queueSorter', many: false },
  'escalation-level': { key: 'escalationLevels', many: true },
  executor: { key: 'executors', many: true },
  'job-source': { key: 'jobSources', many: true },
  'machine-source': { key: 'machines', many: true },
  'usage-source': { key: 'usageSources', many: true },
  notifier: { key: 'notifiers', many: true },
  'vault-backend': { key: 'vaultBackends', many: true },
  'memory-backend': { key: 'memoryBackend', many: false },
  monitor: { key: 'monitors', many: true },
  'browser-driver': { key: 'browserDrivers', many: true },
  gateway: { key: 'gateways', many: true },
  policy: { key: 'policies', many: true },
  taxonomy: { key: 'taxonomy', many: false },
  advisor: { key: 'advisors', many: true },
  'ui-check': { key: 'uiChecks', many: true },
  'signal-format': { key: 'signalFormats', many: true },
  'change-classifier': { key: 'changeClassifiers', many: true },
};

/** What the plugins config (or the built-in instances) names now, section by section. */
export interface Configured {
  router?: InstanceSpec; queueSorter: InstanceSpec; escalationLevels: InstanceSpec[]; executors: InstanceSpec[];
  jobSources: InstanceSpec[]; machines: InstanceSpec[]; usageSources: InstanceSpec[]; notifiers: InstanceSpec[]; vaultBackends: InstanceSpec[]; memoryBackend: InstanceSpec; monitors: InstanceSpec[]; browserDrivers: InstanceSpec[]; gateways: InstanceSpec[]; policies: InstanceSpec[]; taxonomy: InstanceSpec; advisors: InstanceSpec[]; uiChecks: InstanceSpec[]; signalFormats: InstanceSpec[]; changeClassifiers: InstanceSpec[];
  /** `routing`, in order; absent: none. */
  routing: RoutingRule[];
  /** `machineDefaults`; absent: none set. */
  machineDefaults: Partial<MachineDefaults>;
  /** `escalationMachine` (issue #442); absent: none set. */
  escalationMachine?: string;
}

/** Every configured instance by role; with no `router` section, the router chosen by detection. */
export function configuredInstances(c: Configured, detectedRouter: InstanceSpec): ConfiguredInstance[] {
  return [
    { role: 'router', instance: c.router ?? detectedRouter },
    { role: 'queue-sorter', instance: c.queueSorter },
    ...c.escalationLevels.map((instance) => ({ role: 'escalation-level' as const, instance })),
    ...c.executors.map((instance) => ({ role: 'executor' as const, instance })),
    ...c.jobSources.map((instance) => ({ role: 'job-source' as const, instance })),
    ...c.machines.map((instance) => ({ role: 'machine-source' as const, instance })),
    ...c.usageSources.map((instance) => ({ role: 'usage-source' as const, instance })),
    ...c.notifiers.map((instance) => ({ role: 'notifier' as const, instance })),
    ...c.vaultBackends.map((instance) => ({ role: 'vault-backend' as const, instance })),
    { role: 'memory-backend', instance: c.memoryBackend },
    ...c.monitors.map((instance) => ({ role: 'monitor' as const, instance })),
    ...c.browserDrivers.map((instance) => ({ role: 'browser-driver' as const, instance })),
    ...c.gateways.map((instance) => ({ role: 'gateway' as const, instance })),
    ...c.policies.map((instance) => ({ role: 'policy' as const, instance })),
    { role: 'taxonomy', instance: c.taxonomy },
    ...c.advisors.map((instance) => ({ role: 'advisor' as const, instance })),
    ...c.uiChecks.map((instance) => ({ role: 'ui-check' as const, instance })),
    ...c.signalFormats.map((instance) => ({ role: 'signal-format' as const, instance })),
    ...c.changeClassifiers.map((instance) => ({ role: 'change-classifier' as const, instance })),
  ];
}

const refuse = (code: EditRefusal['code'], error: string): EditRefusal => ({ ok: false, code, error });

/** A job source that would take the same work as one configured (issue #1264): refused, naming that one. */
function duplicateRefusal(role: Role, spec: InstanceSpec, ctx: EditContext): EditRefusal | undefined {
  if (role !== 'job-source') return undefined;
  const first = duplicateJobSource(spec, ctx.configured, (id) => ctx.find(id)?.definition);
  return first === undefined ? undefined
    : refuse('conflict', `job source ${first} already takes this work (the same account or app, label and repositories): edit ${first}, or remove it first`);
}

/** The options marked `.meta({ commandBearing: true })` in the plugin's schema. */
export function commandBearingKeys(def: PluginDefinition): string[] {
  const props = optionsJsonSchema(def).properties;
  if (!props || typeof props !== 'object') return [];
  return Object.entries(props as Record<string, { commandBearing?: unknown }>).filter(([, p]) => p?.commandBearing === true).map(([k]) => k);
}

function specNode(spec: InstanceSpec): Record<string, unknown> {
  return { name: spec.name, plugin: spec.plugin, ...(spec.options && Object.keys(spec.options).length ? { options: spec.options } : {}) };
}

/** The plugins config as edited: a plain object, a section an array (a list role) or one instance. */
type Plugins = Record<string, unknown>;

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isInstance = (x: unknown): x is InstanceSpec => isObject(x);

/** Put `next` (its options, and its name: a rename) in place of the configured instance `name` of `role`, touching nothing else. */
function place(doc: Plugins, role: Role, name: string, next: InstanceSpec, configured: readonly ConfiguredInstance[]): void {
  const { key, many } = SECTIONS[role];
  const section = doc[key];
  if (!many) {
    doc[key] = isInstance(section) && section.plugin === next.plugin && section.name === next.name
      ? { ...section, options: next.options ?? {} }
      : specNode(next);
    return;
  }
  if (Array.isArray(section)) {
    const at = section.findIndex((item) => isInstance(item) && item.name === name);
    if (at >= 0) {
      section[at] = { ...(section[at] as InstanceSpec), name: next.name, options: next.options ?? {} };
      return;
    }
  }
  // No section yet: the built-in instances fill this role; write them all, this one changed.
  doc[key] = configured.filter((c) => c.role === role).map((c) => specNode(c.instance.name === name ? next : c.instance));
}

/** Append `next` to a list role, or remove instance `name` from it (`next` null); nothing else changes. */
export function list(doc: Plugins, role: ListRole, name: string, next: InstanceSpec | null, configured: readonly ConfiguredInstance[]): void {
  const { key } = SECTIONS[role];
  const section = doc[key];
  if (Array.isArray(section)) {
    doc[key] = next ? [...section, specNode(next)] : section.filter((item) => !(isInstance(item) && item.name === name));
    return;
  }
  // No section yet: the built-in instances fill this role; write them, with this change.
  const now = configured.filter((c) => c.role === role).map((c) => c.instance).filter((i) => next || i.name !== name);
  doc[key] = [...now, ...(next ? [next] : [])].map(specNode);
}

/** Move escalation level `name` to position `to` (clamped); every other entry keeps its order. */
function move(doc: Plugins, name: string, to: number, configured: readonly ConfiguredInstance[]): void {
  const { key } = SECTIONS['escalation-level'];
  // No section yet: the built-in levels fill the role; write them, so there is an order to change.
  const section = Array.isArray(doc[key]) ? [...doc[key] as unknown[]] : configured.filter((c) => c.role === 'escalation-level').map((c) => specNode(c.instance));
  const from = section.findIndex((item) => isInstance(item) && item.name === name);
  const [entry] = section.splice(from, 1);
  section.splice(Math.max(0, Math.min(to, section.length)), 0, entry);
  doc[key] = section;
}

/**
 * What still names executor `name` in the plugins config as it is now: job sources (their `executor`), machines
 * (their `executors`; absent on a `local` instance: every one, which names none) — each option the
 * plugin's default when unset, a section absent: the built-in instances — and routing rules.
 */
function executorUsers(name: string, doc: Plugins, ctx: EditContext): string[] {
  const file = doc as { jobSources?: InstanceSpec[]; machines?: InstanceSpec[]; routing?: RoutingRule[] };
  const options = (i: InstanceSpec): Record<string, unknown> => {
    const def = ctx.find(i.plugin)?.definition;
    const parsed = def ? parseOptions(def, i.options ?? {}) : undefined;
    return parsed?.ok ? parsed.options : (i.options ?? {});
  };
  const section = (role: Role, key: 'jobSources' | 'machines') => file[key] ?? ctx.configured.filter((c) => c.role === role).map((c) => c.instance);
  return [
    ...section('job-source', 'jobSources').filter((i) => options(i).executor === name).map((i) => `job source ${i.name}`),
    ...section('machine-source', 'machines').filter((i) => { const x = options(i).executors; return Array.isArray(x) && x.includes(name); }).map((i) => `machine ${i.name}`),
    ...(file.routing ?? []).filter((r) => r.set?.executor === name).map((r) => `routing rule ${r.name}`),
  ];
}

/**
 * Why `options` do not name a configured machine in every machine option of `def` (issue #174): a
 * machine is always named, and only one the machine sources list. Undefined when they do.
 */
function machineProblem(def: PluginDefinition, options: Record<string, unknown>, ctx: EditContext): string | undefined {
  const known = ctx.configured.filter((c) => c.role === 'machine-source').map((c) => c.instance.name);
  const pick = known.length ? `pick one of ${known.join(', ')}` : 'attach one first';
  for (const key of machineOptions(def)) {
    const v = options[key];
    if (v === undefined || v === '') return `${def.id} runs on a machine: ${pick}`;
    if (typeof v !== 'string' || !known.includes(v)) return `${key}: machine ${String(v)} is not a configured machine: ${pick}`;
  }
  return undefined;
}

/**
 * What still names machine `name` in a machine option (issue #174): escalation levels, usage sources, any
 * instance of a plugin with one; and the default escalation machine (issue #442).
 */
function machineUsers(name: string, ctx: EditContext): string[] {
  return [
    ...ctx.configured.filter(({ instance }) => {
      const def = ctx.find(instance.plugin)?.definition;
      return def !== undefined && machineOptions(def).some((k) => instance.options?.[k] === name);
    }).map(({ role, instance }) => `${role} ${instance.name}`),
    ...(ctx.escalationMachine === name ? ['the default escalation machine'] : []),
  ];
}

/** The default escalation machine (issue #442): a configured machine, or none. */
function applyEscalationMachine(e: Extract<PluginsEdit, { action: 'escalation-machine' }>, ctx: EditContext): EditResult {
  if (e.machine !== null) {
    const known = ctx.configured.filter((c) => c.role === 'machine-source').map((c) => c.instance.name);
    if (!known.includes(e.machine)) return refuse('invalid', `machine ${e.machine} is not a configured machine: ${known.length ? `pick one of ${known.join(', ')}` : 'attach one first'}`);
  }
  if ((ctx.escalationMachine ?? null) === e.machine) return { ok: true, changed: false };
  return writePlugins(ctx.config, e.version, (doc) => {
    if (e.machine === null) delete doc.escalationMachine;
    else doc.escalationMachine = e.machine;
  });
}

const CHANGED = 'the plugins config changed since it was read; reload and edit again';

/**
 * Apply `change` to the plugins config read now, and replace it if it is still at `version`. The
 * result must be a valid plugins config; what was stored before need not be, so an edit can mend it.
 */
export function writePlugins(config: ConfigRecords, version: string, change: (doc: Plugins) => EditRefusal | void): EditResult {
  const value = config.read(PLUGINS);
  if (config.version(PLUGINS) !== version) return refuse('conflict', CHANGED);
  const doc: Plugins = isObject(value) ? structuredClone(value) : { version: 1 };
  const refused = change(doc);
  if (refused) return refused;
  const problem = pluginsConfigProblem(doc);
  if (problem) return refuse('invalid', problem);
  if (!config.write(PLUGINS, doc, version)) return refuse('conflict', CHANGED);
  return { ok: true, changed: true };
}

/**
 * POST /ui/api/routing (design.md "Routing rules (issue #18)"): the whole ordered list replaces the
 * `routing` section; nothing else changes. `targetProblem`: why a rule names a machine or
 * executor that is not configured, refused like an invalid rule.
 */
export function applyRoutingEdit(e: RoutingEdit, config: ConfigRecords, targetProblem: (rules: RoutingRule[]) => string | undefined): EditResult {
  const parsed = parseRoutingRules(e.rules);
  if (!parsed.ok) return refuse('invalid', parsed.error);
  const problem = targetProblem(parsed.rules);
  if (problem) return refuse('invalid', problem);
  return writePlugins(config, e.version, (doc) => { doc.routing = parsed.rules; });
}

/** One edit, as the log line says it. */
export const describeEdit = (e: Exclude<PluginsEdit, { action: 'rescan' }>): string => (e.action === 'escalation-machine'
  ? `the default escalation machine is ${e.machine ?? 'none'}`
  : `${e.action} ${e.role} ${e.action === 'select' ? String(e.plugin) : e.name}${e.action === 'options' && e.rename && e.rename !== e.name ? ` renamed ${e.rename}` : ''}`);

export function applyEdit(e: Exclude<PluginsEdit, { action: 'rescan' }>, ctx: EditContext): EditResult {
  if (e.action === 'add' || e.action === 'remove') return applyListEdit(e, ctx);
  if (e.action === 'escalation-machine') return applyEscalationMachine(e, ctx);
  if (e.action === 'move') {
    const levels = ctx.configured.filter((c) => c.role === 'escalation-level');
    const at = levels.findIndex((c) => c.instance.name === e.name);
    if (at < 0) return refuse('not_found', `no escalation-level instance named ${e.name}`);
    if (!Number.isInteger(e.to) || e.to < 0 || e.to >= levels.length) return refuse('invalid', `to must be a position from 0 to ${levels.length - 1}`);
    if (at === e.to) return { ok: true, changed: false };
    return writePlugins(ctx.config, e.version, (doc) => move(doc, e.name, e.to, ctx.configured));
  }
  if (e.action === 'options') {
    const current = ctx.configured.find((c) => c.role === e.role && c.instance.name === e.name);
    if (!current) return refuse('not_found', `no ${e.role} instance named ${e.name}`);
    const def = ctx.find(current.instance.plugin)?.definition;
    if (!def) return refuse('conflict', `plugin ${current.instance.plugin} is not loaded: its options cannot be checked; install it again, or remove ${e.name}`);
    const noMachine = machineProblem(def, e.options, ctx);
    if (noMachine) return refuse('invalid', noMachine);
    const parsed = parseOptions(def, e.options);
    if (!parsed.ok) return refuse('invalid', parsed.error);
    const next = { ...current.instance, options: e.options };
    const duplicate = duplicateRefusal(e.role, next, ctx);
    if (duplicate) return duplicate;
    if (e.rename !== undefined && e.rename !== e.name) return applyRename(e.name, e.rename, next, e.version, e.role, ctx);
    return writePlugins(ctx.config, e.version, (doc) => place(doc, e.role, e.name, next, ctx.configured));
  }

  const current = ctx.configured.find((c) => c.role === e.role);
  const found = ctx.find(e.plugin);
  if (!found) return refuse('not_found', `no plugin ${e.plugin}`);
  if (found.definition.role !== e.role) return refuse('conflict', `${e.plugin} is a ${found.definition.role} plugin, not a ${e.role} plugin`);
  if (found.detection.status !== 'available') {
    return refuse('conflict', `${e.plugin} is ${found.detection.status} here: ${found.detection.reason}`);
  }
  if (current?.instance.plugin === e.plugin) return { ok: true, changed: false };
  return writePlugins(ctx.config, e.version, (doc) => place(doc, e.role, current?.instance.name ?? e.plugin, { name: e.plugin, plugin: e.plugin }, ctx.configured));
}

/**
 * Machine `name` takes the name `to`, with options as `next` holds them, in one write (issue #205): every
 * machine option and routing rule naming it follows. Refused while a job runs there, waits in a pane
 * there or waits pinned to it: those name the machine by its id. Only a machine is renamed.
 */
function applyRename(name: string, to: string, next: InstanceSpec, version: string, role: Role, ctx: EditContext): EditResult {
  if (role !== 'machine-source') return refuse('invalid', `only a machine is renamed; ${name} is a ${role} instance`);
  if (ctx.configured.some((c) => c.role === role && c.instance.name === to)) return refuse('conflict', `a machine is already named ${to}`);
  const jobs = [...new Set([...ctx.inUse(role, name), ...(ctx.pinned?.(name) ?? [])])];
  if (jobs.length) return refuse('conflict', `${name} still has jobs (${jobs.join(', ')}): wait for them to end, release their waits or cancel them (its Machines card lists them), then rename it`);
  return writePlugins(ctx.config, version, (doc) => {
    place(doc, role, name, { ...next, name: to }, ctx.configured);
    for (const { role: r, instance } of ctx.configured) {
      const def = ctx.find(instance.plugin)?.definition;
      const keys = def ? machineOptions(def).filter((k) => instance.options?.[k] === name) : [];
      if (keys.length) place(doc, r, instance.name, { ...instance, options: { ...instance.options, ...Object.fromEntries(keys.map((k) => [k, to])) } }, ctx.configured);
    }
    if (Array.isArray(doc.routing)) {
      doc.routing = doc.routing.map((rule: unknown) => (isObject(rule) && isObject(rule.set) && rule.set.machine === name ? { ...rule, set: { ...rule.set, machine: to } } : rule));
    }
    if (doc.escalationMachine === name) doc.escalationMachine = to;
  });
}

function applyListEdit(e: Extract<PluginsEdit, { action: 'add' | 'remove' }>, ctx: EditContext): EditResult {
  const current = ctx.configured.find((c) => c.role === e.role && c.instance.name === e.name);
  if (e.action === 'remove') {
    if (!current) return refuse('not_found', `no ${e.role} instance named ${e.name}`);
    const jobs = ctx.inUse(e.role, e.name);
    if (jobs.length) return refuse('conflict', `${e.name} still has jobs (${jobs.join(', ')}): ${e.role === 'machine-source' ? 'wait for them to end, release their waits or cancel them (its Machines card lists them)' : 'wait for them to end, or cancel them'}, then remove it`);
    return writePlugins(ctx.config, e.version, (doc) => {
      const users = e.role === 'executor' ? executorUsers(e.name, doc, ctx) : e.role === 'machine-source' ? machineUsers(e.name, ctx) : [];
      if (users.length) return refuse('conflict', `${e.role === 'executor' ? 'executor' : 'machine'} ${e.name} is named by ${users.join(', ')}; change ${users.length === 1 ? 'it' : 'them'} first`);
      list(doc, e.role, e.name, null, ctx.configured);
      return undefined;
    });
  }
  if (current) return refuse('conflict', `a ${e.role} instance is already named ${e.name}`);
  const found = ctx.find(e.plugin);
  if (!found) return refuse('not_found', `no plugin ${e.plugin}`);
  if (found.definition.role !== e.role) return refuse('conflict', `${e.plugin} is a ${found.definition.role} plugin, not a ${e.role} plugin`);
  if (found.detection.status !== 'available') {
    return refuse('conflict', `${e.plugin} is ${found.detection.status} here: ${found.detection.reason}`);
  }
  const noMachine = machineProblem(found.definition, e.options ?? {}, ctx);
  if (noMachine) return refuse('invalid', noMachine);
  if (e.options) {
    const parsed = parseOptions(found.definition, e.options);
    if (!parsed.ok) return refuse('invalid', parsed.error);
  }
  const duplicate = duplicateRefusal(e.role, { name: e.name, plugin: e.plugin, options: e.options ?? {} }, ctx);
  if (duplicate) return duplicate;
  return writePlugins(ctx.config, e.version, (doc) => list(doc, e.role, e.name, { name: e.name, plugin: e.plugin, ...(e.options ? { options: e.options } : {}) }, ctx.configured));
}
