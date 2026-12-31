// Attaching an ssh target from the UI (design.md "Machines from the UI", issues #18, #74): a new
// `ssh` instance appended to the plugins config's `machines`, every other entry kept. The ssh
// target is a detected one or a typed plain `[user@]host` (issue #293: an ephemeral container has no
// ~/.ssh/config); herdr is checked over ssh here, by name as every call finds it (issue #311), and its host key is the one the person
// confirmed (issue #293) or the user's known_hosts holds (design.md "Target authentication"). The result is checked
// against the plugins config's schema and the ssh plugin's options before it replaces the record,
// against the version the edit was read at. Editing and removing a machine is a plugins edit (edit.ts).
// It runs herdr when one of its executors is herdr-claude or herdr-omp; lanes and executors left
// out are the machine defaults, which the Machines view also edits here. Without an ssh target it adds
// this machine (issue #260): a `local` instance with the herdr session named, which is started first.
// An ssh target that is this machine is added so too, with no ssh (issue #275). In a container, which is
// not a machine, adding this machine is refused with the way that works there, and no target is this machine.
import type { ConfigRecords } from '../domain/ports.ts';
import type { ConfiguredInstance, InstanceSpec, MachineDefaults, MachineDefaultsEdit, MachineEdit } from '../domain/types.ts';
import { isPlainTarget } from '../executors/ssh.ts';
import type { HerdrInstall } from '../domain/herdr-install.ts';
import { HERDR_NOT_FOUND, type ResolvedTarget } from '../machines/index.ts';
import { herdrExecutor, herdrRequired } from './herdr-guard.ts';
import { list, writePlugins, type EditRefusal, type EditResult } from './edit.ts';
import client from './machine-source/client/index.ts';
import local from './machine-source/local/index.ts';
import ssh from './machine-source/ssh/index.ts';
import { parseOptions } from './options.ts';
import { PLUGINS } from './plugins-config.ts';

export interface MachineEditContext {
  config: ConfigRecords;
  /** What the plugins config (or the built-in instances) names now. */
  configured: readonly ConfiguredInstance[];
  /** The configured executor instances. */
  executors: readonly InstanceSpec[];
  /** What a machine attached without lanes or executors gets. */
  defaults: MachineDefaults;
  sshTargets(): { targets: string[] };
  /** The host key that ssh target is pinned to (`hostKey`: the one confirmed) and, when it is to run herdr, herdr's absolute path there; rejects with the reason. */
  resolveTarget(ssh: string, o: { herdr: boolean; hostKey?: string }): Promise<ResolvedTarget>;
  /** Whether herdr is missing on this machine (issue #3477). */
  herdrMissingHere(): Promise<boolean>;
  /** The herdr install pack for a machine by its name, or for this machine when none is given (issue #3483). */
  herdrInstall?(machine?: string): Promise<HerdrInstall>;
  /** Starts this machine's herdr session (issue #260); rejects with the reason. */
  startSession(session: string): Promise<unknown>;
  /** A plugin's machine options: each part naming no machine runs on this machine once it is added. */
  machineOptionsOf(plugin: string): string[];
  /** Whether this host may be a machine (`HOPPER_LOCAL_MACHINE`): false in the container (issue #141). */
  localMachine: boolean;
  /** Whether an ssh target is this machine (issue #275). */
  isThisMachine(ssh: string): Promise<boolean>;
}

/**
 * Why this machine cannot be added in a container (issue #275), and the way that works there: the
 * container is not a machine (issue #141), so the computer it runs on is attached like any other.
 */
export const IN_A_CONTAINER = 'the hopper runs in a container, and the container is not a machine. To run jobs on the computer it runs on, add it with Add machine → A computer: run the line it shows there';

/** The sections whose parts run on a machine they name (issue #174). */
const ON_A_MACHINE = ['escalationLevels', 'usageSources'] as const;

/** The executor plugins that run in a machine's herdr. */
const HERDR_EXECUTORS = ['herdr-claude', 'herdr-omp'];

/** Whether a machine with these executors runs herdr: one of them is an instance of a plugin that needs it. */
export const needsHerdr = (executors: readonly string[], instances: readonly InstanceSpec[]): boolean =>
  executors.some((x) => HERDR_EXECUTORS.includes(instances.find((i) => i.name === x)?.plugin ?? ''));

const refuse = (code: EditRefusal['code'], error: string): EditRefusal => ({ ok: false, code, error });

function unknownExecutors(list: readonly string[], executors: readonly InstanceSpec[]): string | undefined {
  const names = executors.map((x) => x.name);
  const missing = list.filter((x) => !names.includes(x));
  if (missing.length === 0) return undefined;
  return `${missing.join(', ')}: not ${missing.length === 1 ? 'an executor instance' : 'executor instances'} in the plugins config (configured: ${names.join(', ') || 'none'})`;
}

/** The machine defaults in effect: the plugins config's `machineDefaults`, a field left out the ssh plugin's own default. */
export function machineDefaults(set: Partial<MachineDefaults>): MachineDefaults {
  const base = parseOptions(ssh, { ssh: 'defaults' });
  if (!base.ok) throw new Error(`the ssh plugin's defaults: ${base.error}`);
  return { lanes: set.lanes ?? (base.options.lanes as number), executors: [...(set.executors ?? (base.options.executors as string[]))] };
}

/** POST /ui/api/machines/defaults (issue #142): the whole `machineDefaults` section; every executor a configured instance. */
export function applyMachineDefaultsEdit(e: MachineDefaultsEdit, config: ConfigRecords, executors: readonly InstanceSpec[]): EditResult {
  const bad = unknownExecutors(e.executors, executors);
  if (bad) return refuse('invalid', bad);
  return writePlugins(config, e.version, (doc) => { doc.machineDefaults = { lanes: e.lanes, executors: [...e.executors] }; });
}

export async function applyMachineEdit(e: MachineEdit, ctx: MachineEditContext): Promise<EditResult> {
  if (ctx.config.version(PLUGINS) !== e.version) return refuse('conflict', 'the plugins config changed since it was read; reload and edit again');
  if (e.ssh === undefined) return ctx.localMachine ? addThisMachine(e, ctx) : refuse('conflict', `could not add ${e.name}: ${IN_A_CONTAINER}`);
  if (!ctx.sshTargets().targets.includes(e.ssh) && !isPlainTarget(e.ssh)) {
    return refuse('invalid', `ssh target ${JSON.stringify(e.ssh)} is not a Host alias in ~/.ssh/config, nor a plain [user@]host`);
  }
  if (ctx.localMachine && await ctx.isThisMachine(e.ssh)) {
    const { ssh: target, ...rest } = e;
    return addThisMachine(rest, ctx, target);
  }
  if (ctx.configured.some((c) => c.role === 'machine-source' && c.instance.name === e.name)) return refuse('conflict', `a machine is already named ${e.name}`);
  const executors = e.executors ?? ctx.defaults.executors;
  const options: Record<string, unknown> = { ...(e.label !== undefined ? { label: e.label } : {}), ssh: e.ssh, lanes: e.lanes ?? ctx.defaults.lanes, executors };
  const parsed = parseOptions(ssh, options);
  if (!parsed.ok) return refuse('invalid', parsed.error);
  const bad = unknownExecutors(executors, ctx.executors);
  if (bad) return refuse('invalid', bad);
  const herdr = needsHerdr(executors, ctx.executors), omp = herdrExecutor(executors, ctx.executors);
  let resolved: ResolvedTarget;
  try {
    resolved = await ctx.resolveTarget(e.ssh, { herdr: herdr || omp !== undefined, ...(e.hostKey !== undefined ? { hostKey: e.hostKey } : {}) });
  } catch (err) {
    if (omp !== undefined && err instanceof Error && err.message.includes(HERDR_NOT_FOUND)) return herdrRequired({ executor: omp, machine: e.name }, await ctx.herdrInstall?.(e.name));
    return refuse('conflict', `could not add ${e.name}: ${err instanceof Error ? err.message : String(err)}`);
  }
  // The probe takes seconds: writePlugins refuses a config that changed meanwhile.
  const there = herdr ? {} : { herdr: false };
  const next: InstanceSpec = { name: e.name, plugin: ssh.id, options: { ...options, ...there, hostKey: resolved.hostKey } };
  return writePlugins(ctx.config, e.version, (doc) => list(doc, 'machine-source', e.name, next, ctx.configured));
}

/**
 * Adding this machine (issue #260): a `local` instance under the name given — no ssh target —, its jobs
 * in the herdr session named (default `hopper`), started here before it is written. Each escalation
 * level and usage source that names no machine runs on it. `target`: the ssh target it was picked as (issue #275).
 */
async function addThisMachine(e: MachineEdit, ctx: MachineEditContext, target?: string): Promise<EditResult> {
  const here = ctx.configured.find((c) => c.role === 'machine-source' && c.instance.plugin === local.id);
  if (here) {
    return refuse('conflict', target === undefined
      ? `this machine is already added, as ${here.instance.name}; edit that one`
      : `ssh target ${target} is this machine, already added as ${here.instance.name}; edit that one`);
  }
  if (ctx.configured.some((c) => c.role === 'machine-source' && c.instance.name === e.name)) return refuse('conflict', `a machine is already named ${e.name}`);
  const session = e.session ?? 'hopper';
  const options: Record<string, unknown> = {
    ...(e.label !== undefined ? { label: e.label } : {}), lanes: e.lanes ?? 4, ...(e.executors ? { executors: e.executors } : {}), session,
  };
  const parsed = parseOptions(local, options);
  if (!parsed.ok) return refuse('invalid', parsed.error);
  if (e.executors) { const bad = unknownExecutors(e.executors, ctx.executors); if (bad) return refuse('invalid', bad); }
  const executors = e.executors ?? ctx.executors.map((x) => x.name);
  const herdr = needsHerdr(executors, ctx.executors), omp = herdrExecutor(executors, ctx.executors);
  if (omp !== undefined && await ctx.herdrMissingHere()) return herdrRequired({ executor: omp, machine: e.name }, await ctx.herdrInstall?.());
  if (herdr) {
    try {
      await ctx.startSession(session);
    } catch (err) {
      return refuse('conflict', `could not start herdr session ${session} on this machine, so it was not added: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const next: InstanceSpec = { name: e.name, plugin: local.id, options };
  return writePlugins(ctx.config, e.version, (doc) => {
    list(doc, 'machine-source', e.name, next, ctx.configured);
    for (const key of ON_A_MACHINE) {
      const section = (doc as Record<string, unknown>)[key];
      if (!Array.isArray(section)) continue;
      for (const item of section as { plugin?: unknown; options?: Record<string, unknown> }[]) {
        if (typeof item?.plugin !== 'string') continue;
        for (const option of ctx.machineOptionsOf(item.plugin)) {
          if (item.options?.[option] === undefined) item.options = { ...item.options, [option]: e.name };
        }
      }
    }
  });
}

/**
 * A machine joining (issue #308): its machine key, the name it asks for, its template and the box the hopper launched
 * (issue #603); `pool` when it joined with the lane pool key, a lane pod (issue #1284); the job pod it started (issue #1283).
 */
export interface MachineJoin { key: string; name: string; template?: string; pool?: true; pod?: string }

/**
 * A job pod's machine removed (issue #1283): the client target that joined with the job pod's join code, and no other
 * machine. None is no change.
 */
export function applyPodLeave(pod: string, ctx: Pick<MachineEditContext, 'config' | 'configured'>): EditRefusal | { ok: true; changed: boolean } {
  const machine = ctx.configured.find((c) => c.role === 'machine-source' && c.instance.plugin === client.id && c.instance.options?.pod === pod);
  if (!machine) return { ok: true, changed: false };
  const r = writePlugins(ctx.config, ctx.config.version(PLUGINS), (doc) => list(doc, 'machine-source', machine.instance.name, null, ctx.configured));
  return r.ok ? { ok: true, changed: true } : r;
}

/** A machine name as the plugins config takes it: letters, digits, `_` and `-`. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;

/**
 * POST /client/join (design.md "Joining a machine", issue #308): a new `client` instance holding the
 * machine key, under the name asked for — `<name>-2`, `-3`, … when a machine already has it — with the
 * machine defaults' lanes and executors. A key a client target already holds joins as that one, unchanged.
 * A lane pod (issue #1284) joins under its own name: a lane pod of that name with another key — its volume was
 * lost — is the same machine, its key replaced, its other options kept. Its name is the pod's, which only one pod
 * holds at a time (a StatefulSet's), so the old key is not in use.
 */
export function applyMachineJoin(j: MachineJoin, ctx: Pick<MachineEditContext, 'config' | 'configured' | 'defaults'>): EditRefusal | { ok: true; machine: string } {
  const machines = ctx.configured.filter((c) => c.role === 'machine-source').map((c) => c.instance);
  const same = machines.find((m) => m.plugin === client.id && m.options?.key === j.key);
  if (same) return { ok: true, machine: same.name };
  if (!NAME.test(j.name)) return refuse('invalid', `a machine name is letters, digits, _ and -, at most 63: ${JSON.stringify(j.name)}`);
  const pod = j.pool ? machines.find((m) => m.plugin === client.id && m.name === j.name && m.options?.pool === true) : undefined;
  if (pod) {
    const r = writePlugins(ctx.config, ctx.config.version(PLUGINS), (doc) => {
      list(doc, 'machine-source', pod.name, null, ctx.configured);
      list(doc, 'machine-source', pod.name, { ...pod, options: { ...pod.options, key: j.key } }, ctx.configured);
    });
    return r.ok ? { ok: true, machine: pod.name } : r;
  }
  const taken = new Set(machines.map((m) => m.name));
  let name = j.name;
  for (let n = 2; taken.has(name); n++) name = `${j.name}-${n}`;
  // A job pod (issue #1283) is its one job's machine, named after the pod: the decider gives it no job (no executors);
  // its job's executor reaches it by name.
  if (j.pod && taken.has(j.pod)) return refuse('conflict', `a machine is already named ${j.pod}: the job pod cannot join as it`);
  if (j.pod) name = j.pod;
  const options = j.pod ? { key: j.key, pod: j.pod, lanes: 1, executors: [] }
    : { key: j.key, ...(j.template ? { template: j.template } : {}), ...(j.pool ? { pool: true } : {}), lanes: ctx.defaults.lanes, executors: [...ctx.defaults.executors] };
  const parsed = parseOptions(client, options);
  if (!parsed.ok) return refuse('invalid', parsed.error);
  const r = writePlugins(ctx.config, ctx.config.version(PLUGINS), (doc) => list(doc, 'machine-source', name, { name, plugin: client.id, options }, ctx.configured));
  return r.ok ? { ok: true, machine: name } : r;
}
