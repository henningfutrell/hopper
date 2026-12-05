// The plugins config: which instance fills which role (design.md "Configuration — the plugins
// config"), the config record `plugins` in the store (design.md "Config in the database"). Read:
// router, queueSorter, escalationLevels, executors, jobSources, machines (this machine and the
// attached ones, issue #74), usageSources, notifiers, vaultBackends (issue #585), memoryBackend (issue #3174 part 3), monitors (issue #3231 part 2), browserDrivers (part 3), gateways (part 4), policies (issue #3176 part 19), taxonomy (issue #3294), advisors (issue #3293), uiChecks (issue #3294 part 5), signalFormats (part 6), changeClassifiers (part 7), routing, machineDefaults, escalationMachine. A UI edit (edit.ts,
// attached-edit.ts) replaces it against its version.
import { z } from 'zod';
import { isModelName } from '../domain/plugins.ts';
import type { InstanceSpec, MachineDefaults, RoutingRule } from '../domain/types.ts';
import { ROUTING_RULES } from '../routing/index.ts';

export type PluginsConfigResult =
  | { missing: true }
  /** `escalationLevels: []` = no levels (questions go straight to the owner); absent = the built-in ones. */
  | {
    router?: InstanceSpec; queueSorter?: InstanceSpec; escalationLevels?: InstanceSpec[]; executors?: InstanceSpec[];
    jobSources?: InstanceSpec[]; machines?: InstanceSpec[]; usageSources?: InstanceSpec[]; notifiers?: InstanceSpec[]; vaultBackends?: InstanceSpec[]; memoryBackend?: InstanceSpec; monitors?: InstanceSpec[]; browserDrivers?: InstanceSpec[]; gateways?: InstanceSpec[]; policies?: InstanceSpec[]; taxonomy?: InstanceSpec; advisors?: InstanceSpec[]; uiChecks?: InstanceSpec[]; signalFormats?: InstanceSpec[]; changeClassifiers?: InstanceSpec[];
    routing?: RoutingRule[]; machineDefaults?: Partial<MachineDefaults>; escalationMachine?: string; warnings: string[];
  }
  | { error: string };

const instance = z.strictObject({
  name: z.string().min(1),
  plugin: z.string().min(1),
  options: z.record(z.string(), z.unknown()).default({}),
});

/** Instances under unique names: `what` names the thing that is keyed by the name. */
const uniqueList = (section: string, keyedBy: string) => z.array(instance).superRefine((list, ctx) => {
  const seen = new Set<string>();
  for (const e of list) {
    if (seen.has(e.name)) ctx.addIssue({ code: 'custom', message: `${section}: ${e.name} named twice; ${keyedBy}` });
    seen.add(e.name);
  }
});

const CONFIG = z.strictObject({
  version: z.literal(1),
  router: instance.optional(),
  queueSorter: instance.optional(),
  // 0..n, lowest first; a level's name is also a question stage, so it is one level and never `human`.
  // It names the level, not a model (issue #209): the model is only its `model` option.
  escalationLevels: uniqueList('escalationLevels', 'a question stage names its level').superRefine((list, ctx) => {
    if (list.some((e) => e.name === 'human')) ctx.addIssue({ code: 'custom', message: 'escalationLevels: human is the human stage; name the level something else' });
    for (const e of list.filter((l) => isModelName(l.name, l.options.model))) {
      ctx.addIssue({ code: 'custom', message: `escalationLevels: ${e.name} is a model name; name the level as a level (its model is its model option)` });
    }
  }).optional(),
  // 1..n; jobs name an executor instance, so a name is one instance.
  executors: uniqueList('executors', 'jobs name their executor').min(1, 'name at least one executor').optional(),
  // 0..n each; a job source's name keys its jobs and sync state.
  jobSources: uniqueList('jobSources', 'jobs and sync state are keyed by it').optional(),
  // 0..n: this machine and the attached ones (issue #74); lanes and jobs are stored under a machine's name.
  machines: uniqueList('machines', 'lanes and jobs are stored under it').optional(),
  usageSources: uniqueList('usageSources', 'readings name their source').optional(),
  notifiers: uniqueList('notifiers', 'logs and /api/plugins name a notifier by it').optional(),
  // 0..n (issue #585); a vault secret kept in a backend names it.
  vaultBackends: uniqueList('vaultBackends', 'a vault secret kept in a backend names it').optional(),
  // Exactly one (issue #3174 part 3): where the memory entries are kept; absent, the built-in database.
  memoryBackend: instance.optional(),
  // 0..n (issue #3231 part 2); a job's wait names a monitor by it. Absent: none.
  monitors: uniqueList('monitors', 'a job\'s wait names a monitor by it').optional(),
  // 0..n (issue #3231 part 3); the UI audit loop reaches a browser server through one. Absent: none.
  browserDrivers: uniqueList('browserDrivers', 'a browser driver is named by it').optional(),
  // 0..n (issue #3231 part 4); each judges untrusted text after the prompt filters, in order. Absent: none.
  gateways: uniqueList('gateways', 'a gateway is named by it').optional(),
  // 0..n (issue #3176 part 19); the policy hook asks each at its decision points, in order. Absent: none.
  policies: uniqueList('policies', 'a policy is named by it').optional(),
  // Exactly one (issue #3294): the behavior taxonomy, the names of the roles and the behavior catalogs; absent, the built-in default-taxonomy.
  taxonomy: instance.optional(),
  // 0..n (issue #3293); the UI audit loop asks each about the UI states it visits. Absent: the built-in designer.
  advisors: uniqueList('advisors', 'an advisor is named by it').optional(),
  // 0..n (issue #3294 part 5); a UI audit target's checks name a UI check by it. Absent: the nine bundled checks.
  uiChecks: uniqueList('uiChecks', 'a UI audit target\'s checks name a UI check by it').optional(),
  // 0..n (issue #3294 part 6); a signed-webhook job source's format names a Signal format by it. Absent: the nine bundled formats.
  signalFormats: uniqueList('signalFormats', 'a signed webhook\'s format names a Signal format by it').optional(),
  // 0..n (issue #3294 part 7); a change rule's classifier names a change classifier by it. Absent: the bundled change-kinds.
  changeClassifiers: uniqueList('changeClassifiers', 'a change rule\'s classifier names a change classifier by it').optional(),
  // Routing rules, in order (issue #18); absent: none.
  routing: ROUTING_RULES.optional(),
  // What a machine attached from the UI starts with (issue #142); a field left out: the ssh plugin's default.
  machineDefaults: z.strictObject({
    lanes: z.number().int().min(1, 'machineDefaults.lanes must be at least 1').optional(),
    executors: z.array(z.string().min(1)).optional(),
  }).optional(),
  // Where a claude-cli level that names no machine runs when the job's machine cannot and several can (issue #442).
  escalationMachine: z.string().min(1).optional(),
});

/** Why a plugins config is refused, or undefined when it is valid. */
export function pluginsConfigProblem(raw: unknown): string | undefined {
  const parsed = CONFIG.safeParse(raw);
  return parsed.success ? undefined : parsed.error.issues.map((i) => `${i.path.join('.') || '(config)'}: ${i.message}`).join('; ');
}

/** The config record that holds it. */
export const PLUGINS = 'plugins';

/** The plugins config checked; `undefined`: there is none yet. */
export function loadPluginsConfig(raw: unknown): PluginsConfigResult {
  if (raw === undefined) return { missing: true };
  const parsed = CONFIG.safeParse(raw);
  if (!parsed.success) return { error: `the plugins config: ${pluginsConfigProblem(raw)}` };
  const warnings: string[] = [];
  const { router, queueSorter, escalationLevels, executors, jobSources, machines, usageSources, notifiers, vaultBackends, memoryBackend, monitors, browserDrivers, gateways, policies, taxonomy, advisors, uiChecks, signalFormats, changeClassifiers, routing, machineDefaults, escalationMachine } = parsed.data;
  return {
    ...(router ? { router } : {}),
    ...(queueSorter ? { queueSorter } : {}),
    ...(escalationLevels ? { escalationLevels } : {}),
    ...(executors ? { executors } : {}),
    ...(jobSources ? { jobSources } : {}),
    ...(machines ? { machines } : {}),
    ...(usageSources ? { usageSources } : {}),
    ...(notifiers ? { notifiers } : {}),
    ...(vaultBackends ? { vaultBackends } : {}),
    ...(memoryBackend ? { memoryBackend } : {}),
    ...(monitors ? { monitors } : {}),
    ...(browserDrivers ? { browserDrivers } : {}),
    ...(gateways ? { gateways } : {}),
    ...(policies ? { policies } : {}),
    ...(taxonomy ? { taxonomy } : {}),
    ...(advisors ? { advisors } : {}),
    ...(uiChecks ? { uiChecks } : {}),
    ...(signalFormats ? { signalFormats } : {}),
    ...(changeClassifiers ? { changeClassifiers } : {}),
    ...(routing ? { routing } : {}),
    ...(machineDefaults ? { machineDefaults } : {}),
    ...(escalationMachine ? { escalationMachine } : {}),
    warnings,
  };
}
