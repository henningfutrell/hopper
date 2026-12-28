// Plugin vocabulary (design.md "Phase 5 — every part is a plugin"; docs/glossary.md).
import type { MachineNote } from './machine-pick.ts';

export type { MachineNote } from './machine-pick.ts';

/** A slot the engine calls through one port. Each slice adds the roles it builds. */
export type Role = 'router' | 'queue-sorter' | 'escalation-level' | 'executor' | 'job-source' | 'machine-source' | 'usage-source' | 'notifier' | 'vault-backend' | 'memory-backend' | 'monitor' | 'browser-driver' | 'gateway' | 'policy' | 'taxonomy' | 'advisor' | 'ui-check' | 'signal-format' | 'change-classifier';
export const ROLES: readonly Role[] = ['router', 'queue-sorter', 'escalation-level', 'executor', 'job-source', 'machine-source', 'usage-source', 'notifier', 'vault-backend', 'memory-backend', 'monitor', 'browser-driver', 'gateway', 'policy', 'taxonomy', 'advisor', 'ui-check', 'signal-format', 'change-classifier'];

/**
 * The plugin contract version (issue #3231, design.md "One plugin model"): the version of `PluginDefinition` and of every
 * role's port this hopper runs. A change that a plugin written for the last version cannot run under adds one; the oldest
 * version this hopper still runs, in compatibility mode, is `OLDEST_PLUGIN_CONTRACT`.
 */
export const PLUGIN_CONTRACT = 1;
export const OLDEST_PLUGIN_CONTRACT = 1;

/** How this hopper runs a plugin's contract: as it is, or in compatibility mode (`reason` says why). */
export type PluginCompatibility = { status: 'current' } | { status: 'compatibility'; reason: string };

/** Why a plugin's declared `contract` cannot run here, or undefined when it can (absent: it can, in compatibility mode). */
export function contractProblem(contract: unknown): string | undefined {
  if (contract === undefined) return undefined;
  if (typeof contract !== 'number' || !Number.isInteger(contract)) return `contract must be a whole number (got ${JSON.stringify(contract)})`;
  if (contract > PLUGIN_CONTRACT) return `refused: contract ${contract} is newer than this hopper's (${PLUGIN_CONTRACT}): update the hopper`;
  if (contract < OLDEST_PLUGIN_CONTRACT) return `refused: contract ${contract} is older than the oldest this hopper runs (${OLDEST_PLUGIN_CONTRACT}): update the plugin`;
  return undefined;
}

/** How a plugin that loaded runs: its declared contract, which `contractProblem` let through. */
export function compatibilityOf(contract: number | undefined): PluginCompatibility {
  if (contract === undefined) return { status: 'compatibility', reason: `declares no contract version: run as contract ${OLDEST_PLUGIN_CONTRACT}` };
  if (contract < PLUGIN_CONTRACT) return { status: 'compatibility', reason: `written for contract ${contract}; this hopper runs ${PLUGIN_CONTRACT}` };
  return { status: 'current' };
}

/** A Claude model alias (`opus`, `sonnet[1m]`) or model id (`claude-opus-4-5`). */
const MODEL_NAME = /^(claude-)?(haiku|sonnet|opus|fable|opusplan)(-[0-9][0-9a-z.-]*)?(\[1m\])?$/i;

/**
 * Whether `name` is a model name (issue #209): a Claude model, or `model`, the model the instance
 * itself names. An escalation level is named as a level; the model it uses is only its `model` option.
 */
export const isModelName = (name: string, model?: unknown): boolean => MODEL_NAME.test(name) || name === model;

/** A plugin's cheap check of whether it can run on this machine. */
export type Detection =
  | { status: 'available'; detail?: string }
  | { status: 'unavailable'; reason: string }
  | { status: 'needs-setup'; reason: string; command: string };

/** One value an option may take, as the plugin read it from the system (a model the `claude` CLI offers), or a configured machine for a machine option. */
export interface OptionChoice {
  value: string;
  label?: string;
  description?: string;
}

/** A plugin plus options, under a name (the plugins config). */
export interface InstanceSpec {
  name: string;
  plugin: string;
  options?: Record<string, unknown>;
}

/** How the router instance was chosen: named in the plugins config, or the first router that can run here. */
export type RouterSelection = 'file' | 'detected';

/** The router as /api/health and /api/router report it. */
export interface RouterStatus {
  /** The configured instance name (e.g. "gate-router"). */
  name: string;
  /** The plugin answering now: the instance's, or "pass-through" when it fell back. */
  plugin: string;
  /** True while advice is falling back: the instance could not start, or its last advice was `source: fallback`. */
  fallback: boolean;
  reason?: string;
}

/** A configured executor that cannot run: the jobs naming it are held with this reason. */
export interface ExecutorUnavailable {
  /** The instance name (what `spec.executor` names). */
  name: string;
  reason: string;
}

/**
 * One instance of a list role in GET /api/plugins. `active` null: it cannot run (`reason`) — an
 * executor's jobs are held, a job or usage source or a notifier is dropped, a machine source leaves no machine.
 */
export interface InstanceStatus {
  instance: InstanceSpec;
  detection: Detection;
  active: string | null;
  reason?: string;
  /** A part that runs claude and names no machine (issue #442): the machine it runs on, or that it needs one picked, in plain words. */
  machine?: MachineNote;
}

/** The actions a notifier may offer the UI (issue #378): send a test event; send every question open at the human now. */
export type NotifierAction = 'test' | 'send-open';

/** One notifier instance in GET /api/plugins: its status and the actions it offers. */
export interface NotifierStatus extends InstanceStatus {
  actions: NotifierAction[];
}

/**
 * What a notifier action did. `status`: the receiver's HTTP status, when one answered. `sent`/`failed`: for `send-open`.
 * `body`: a webhook subscription's Send test only (issue #3346), the first 500 characters of the receiver's answer.
 */
export interface NotifierActionResult {
  ok: boolean;
  status?: number;
  detail: string;
  body?: string;
  sent?: number;
  failed?: number;
}

export type NotifierActionOutcome =
  | { ok: true; result: NotifierActionResult }
  | { ok: false; code: 'invalid' | 'not_found'; error: string };

/** One instance as the plugins config (or, with no section, the built-in instances) names it now: what an options edit acts on. */
export interface ConfiguredInstance {
  role: Role;
  instance: InstanceSpec;
}

/** The roles with exactly one instance, whose plugin the UI may select. */
export type SelectableRole = 'router' | 'queue-sorter' | 'memory-backend' | 'taxonomy';
export const SELECTABLE_ROLES: readonly SelectableRole[] = ['router', 'queue-sorter', 'memory-backend', 'taxonomy'];

/** The roles with 0..n instances (executors: 1..n), each added or removed from the UI under its own name. */
export type ListRole = 'escalation-level' | 'executor' | 'job-source' | 'machine-source' | 'usage-source' | 'notifier' | 'vault-backend' | 'monitor' | 'browser-driver' | 'gateway' | 'policy' | 'advisor' | 'ui-check' | 'signal-format' | 'change-classifier';
export const LIST_ROLES: readonly ListRole[] = ['escalation-level', 'executor', 'job-source', 'machine-source', 'usage-source', 'notifier', 'vault-backend', 'monitor', 'browser-driver', 'gateway', 'policy', 'advisor', 'ui-check', 'signal-format', 'change-classifier'];

/** The queue order (DecisionInputs.queueOrder): the waiting jobs as the queue sorter ordered them, and which instance did. */
export interface QueueOrder {
  /** The queue-sorter instance name. */
  sorter: string;
  /** Job ids. */
  jobIds: string[];
}

/**
 * The queue sorter in GET /api/plugins. `active`: the plugin answering — `priority` when the
 * configured one cannot run. `fallback`: it cannot run, or its last sort threw or returned garbage
 * (that call answered with priority's order); `reason` says which.
 */
export interface QueueSorterStatus {
  instance: InstanceSpec;
  detection: Detection;
  active: string;
  fallback: boolean;
  reason?: string;
}

/**
 * The memory backend in GET /api/plugins (issue #3174 part 3). `active`: the plugin keeping the entries — `database` when
 * the configured one cannot run. `fallback`: it cannot run, or its last call threw (the database answered that call);
 * `reason` says which.
 */
export type MemoryBackendStatus = QueueSorterStatus;

/**
 * The behavior taxonomy in GET /api/plugins (issue #3294, design.md "The behavior taxonomy"): the configured instance and the
 * taxonomy the hopper runs on. `active`: the plugin whose taxonomy it is — `default-taxonomy` when the configured one cannot
 * run or gives no taxonomy the checks keep (`fallback`, `reason` says why).
 */
export interface TaxonomyStatus extends QueueSorterStatus { taxonomy: import('./behavior-taxonomy.ts').BehaviorTaxonomy }

/**
 * POST /ui/api/plugins (design.md "UI and mutation"). `version` is GET /api/plugins
 * `config.version`, read with the form: a config changed since is refused.
 */
export type PluginsEdit =
  /**
   * One instance's whole options object, command-bearing options too (issue #198). A machine-source
   * instance may also take a new name, `rename`, in the same write (issue #205).
   */
  | { action: 'options'; role: Role; name: string; options: Record<string, unknown>; rename?: string; version: string }
  /** A plugin, detected available, fills the role under its own id. */
  | { action: 'select'; role: SelectableRole; plugin: string; version: string }
  /**
   * A plugin, detected available, as a new instance `name` of a list role, with the plugin's defaults
   * and `options`. A plugin with a machine option needs it named here (issue #174).
   */
  | { action: 'add'; role: ListRole; plugin: string; name: string; options?: Record<string, unknown>; version: string }
  /** Instance `name` of a list role leaves the plugins config; an executor still named elsewhere is refused. */
  | { action: 'remove'; role: ListRole; name: string; version: string }
  /** Escalation level `name` moves to position `to` (0 is the lowest level); the others keep their order. */
  | { action: 'move'; role: 'escalation-level'; name: string; to: number; version: string }
  /**
   * The default escalation machine (issue #442): where a claude-cli level that names no machine runs when
   * the job's machine cannot and several can. A configured machine; null: none.
   */
  | { action: 'escalation-machine'; machine: string | null; version: string }
  /** Load custom plugins added since start and re-run every detection. */
  | { action: 'rescan' };

export type PluginsEditOutcome =
  | { ok: true; report: PluginsReport }
  | { ok: false; code: 'invalid' | 'not_found' | 'conflict' | 'herdr-required'; error: string };

/** GET /api/plugins. */
export interface PluginsReport {
  roles: Role[];
  /**
   * `source: defaults`: the plugins config could not be read at start, so the built-in instances run.
   * `version`: sha-256 of the plugins config, or `missing`; an edit carries it back.
   */
  config: { source: 'stored' | 'defaults'; version: string; loadedAt?: string; error?: string; warnings: string[] };
  /** Every configured instance, by role — each one's options are its own. */
  instances: ConfiguredInstance[];
  router: { instance: InstanceSpec; selection: RouterSelection; detection: Detection; active: string; fallback: boolean; reason?: string };
  queueSorter: QueueSorterStatus;
  /** Where the memory entries are kept (issue #3174 part 3): the configured backend, or `database` standing in for it (`fallback`). */
  memoryBackend: MemoryBackendStatus;
  /** The names of the roles and the behavior catalogs (issue #3294): the configured taxonomy, or the default standing in for it (`fallback`). */
  taxonomy: TaxonomyStatus;
  /** The escalation levels now, lowest first (a live role). `active` null: that level cannot run, and escalates every question it gets. */
  escalationLevels: InstanceStatus[];
  /** The default escalation machine (issue #442); absent: none set. */
  escalationMachine?: string;
  /** The list roles as the plugins config names them now: each follows it live (executors since issue #142, the machine sources — this machine and the attached ones, issue #74 — since issue #18, the rest since issue #356). */
  executors: { instances: InstanceStatus[] };
  jobSources: { instances: InstanceStatus[] };
  machines: { instances: InstanceStatus[] };
  usageSources: { instances: InstanceStatus[] };
  /** `actions`: what a running notifier offers the UI (issue #378): `test`, `send-open`. */
  notifiers: { instances: NotifierStatus[] };
  /** Where vault secrets may be kept outside the hopper (issue #585): 0..n, live. */
  vaultBackends: { instances: InstanceStatus[] };
  /** The monitor plugins a job's wait reads a target through (issue #3231 part 2, `on: monitor <instance> <target>`): 0..n, live; none by default. */
  monitors: { instances: InstanceStatus[] };
  /** The browser drivers the UI audit loop reaches a browser server in a box through (issue #3231 part 3): 0..n, live; none by default. */
  browserDrivers: { instances: InstanceStatus[] };
  /** The gateways that judge untrusted text after the prompt filters (issue #3231 part 4, the `promptFilters` security control): 0..n, live; none by default. */
  gateways: { instances: InstanceStatus[] };
  /** The policies the policy hook asks at its decision points (issue #3176 part 19, the `policyHook` security control): 0..n, live; none by default. */
  policies: { instances: InstanceStatus[] };
  /** The advisor personas the UI audit loop asks about each UI state (issue #3293): 0..n, live; the built-in `designer` by default. */
  advisors: { instances: InstanceStatus[] };
  /** The UI checks the UI audit loop runs on each visit a target names (issue #3294 part 5): 0..n, live; the nine bundled checks by default. */
  uiChecks: { instances: InstanceStatus[] };
  /** The Signal formats a signed webhook's deliveries go through (issue #3294 part 6): 0..n, live; the nine bundled formats by default. */
  signalFormats: { instances: InstanceStatus[] };
  /** The change classifiers a change rule names (issue #3294 part 7): 0..n, live; the bundled `change-kinds` by default. */
  changeClassifiers: { instances: InstanceStatus[] };
  plugins: {
    id: string; role: Role; describe: string; builtin: boolean; path?: string;
    /** The plugin's own version, as it declares it (issue #3231): the code its instances run. Absent: none declared; a built-in runs this hopper's. */
    version?: string;
    /** The plugin contract version it declares (a built-in: this hopper's); absent: none. */
    contract?: number;
    /** Whether it runs as it is or in compatibility mode. A plugin this hopper cannot run is refused (`errors`), never listed. */
    compatibility: PluginCompatibility;
    /** An executor's harness adapter (issue #3019 part 7): the harness it runs and where its model calls are read. Absent: unmetered. */
    harness?: import('./usage-events.ts').HarnessAdapter;
    detection: Detection;
    /** The options as JSON Schema. */
    options: Record<string, unknown>;
    /** Option choices, by option name: the values the plugin read from the system at start or the last rescan. */
    choices?: Record<string, OptionChoice[]>;
  }[];
  /** Custom plugins refused at load. */
  errors: { path: string; error: string }[];
  warnings: string[];
}

/**
 * A store install, kept in the database (issue #93): what was installed from the plugin store. Its
 * code is unpacked into the work dir and restored from the store by `tree` (design.md "Plugin store").
 */
export interface PluginInstall { id: string; role: Role; describe: string; commit: string; tree: string; installedAt: string }

/** One plugin of the plugin store in GET /api/plugin-store (design.md "Plugin store"). */
export interface PluginStoreEntry {
  id: string;
  role: Role;
  describe: string;
  /** In the store catalogue now; false: a store install the catalogue no longer lists. */
  listed: boolean;
  /** A store install. `current`: its directory equals the catalogue's at the store's head. */
  installed?: { commit: string; installedAt: string; current: boolean };
  /** Installed again since start: the daemon still runs the code it first loaded. */
  restartPending: boolean;
}

/**
 * Where the plugin store is (issue #445), an instance setting: the default plugin store, none, or a git
 * repository (URL or path) an instance admin named. Never set: the default plugin store.
 */
export type PluginStoreSource = { kind: 'default' } | { kind: 'none' } | { kind: 'repo'; repo: string };

/**
 * GET /api/plugin-store. `unavailable`: no plugin store (`reason`); the store installs are still listed,
 * so they can be removed. `error`: the last read failed (`error`); `commit`, `checkedAt` and the plugins
 * are the last good read's — of the plugin store `from` when that read was of another one.
 */
export interface PluginStoreReport {
  state: 'unavailable' | 'ready' | 'error';
  reason?: string;
  error?: string;
  /** The plugin store setting's kind. */
  source: PluginStoreSource['kind'];
  /** The plugin store in use: the setting's repository or the default plugin store; absent: none. */
  repo?: string;
  /** The default plugin store; absent: this build has none. */
  defaultRepo?: string;
  /** The plugin store the catalogue shown was read from, when it is not `repo`: nothing installs from it. */
  from?: string;
  /** The store's head the catalogue was read at. */
  commit?: string;
  checkedAt?: string;
  plugins: PluginStoreEntry[];
}

/** POST /ui/api/plugin-store. `install` also updates a store install to the store's head; `source` sets the plugin store and reads it. */
export type PluginStoreEdit =
  | { action: 'refresh' }
  | { action: 'source'; source: PluginStoreSource }
  | { action: 'install'; id: string }
  | { action: 'remove'; id: string };

export type PluginStoreEditOutcome =
  | { ok: true; report: PluginStoreReport }
  | { ok: false; code: 'not_found' | 'conflict'; error: string };
