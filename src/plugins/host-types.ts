// The plugin host's contract (index.ts builds it): what it is given, and what it offers the
// composition root and the HTTP edge.
import type { ConfigRecords } from '../domain/ports.ts';
import type { Clock, EscalationLevel, MachineSource, Notifier, NotifierEvents, UsageSource } from '../domain/ports.ts';
import type {
  AttachedMachine, HostKeyOfferOutcome, NotifierAction, NotifierActionOutcome, InstanceSpec, MachineDefaultsEdit, MachineEdit, MachineEditOutcome, MachinesConfig, PluginsEdit, PluginsEditOutcome, PluginsReport, RouterStatus, RoutingEdit, RoutingEditOutcome, RoutingReport, RoutingRule,
} from '../domain/types.ts';
import type { MachineJoin } from './attached-edit.ts';
import type { AttachedEditOptions } from './attached-slot.ts';
import type { BuiltExecutor } from './executor-slot.ts';
import type { BuiltJobSource } from './source-slots.ts';
import type { ConfiguredBackend } from '../domain/vault.ts';
import type { MemoryBackend } from '../domain/repo-memory.ts';
import type { BrowserDriver } from '../domain/ui-audit-graph.ts'; import type { GatewayRequest } from '../domain/plugin-gateways.ts'; import type { GatewayPass } from './gateway-slot.ts'; import type { PolicyOutcome, PolicyRequest } from '../domain/plugin-policies.ts'; import type { AdvisorPass, AdvisorSubject } from '../domain/plugin-advisors.ts'; import type { UiInspect } from '../domain/plugin-ui-checks.ts'; import type { SignalFormatPlugin } from '../domain/plugin-signal-formats.ts'; import type { GuardedClassifier } from '../domain/plugin-change-classifiers.ts'; import type { UiDriverId } from '../domain/ui-audit-settings.ts';
import type { DetectionKit, ExecutorContext, UsageSourceContext, JobSourceContext, MachineSourceContext, PluginDefinition, PluginLogger, QueueSorter, Router } from './sdk.ts';

export interface PluginHostOptions {
  /** Custom plugins, one directory each; undefined: none (design.md "Where plugins live"). */
  pluginDir?: string;
  /** Store installs, unpacked into the work dir (the plugin store's `installedDir`); undefined: none. */
  installedDir?: string;
  /** Where the plugins config is kept: the store's config records. */
  config: ConfigRecords;
  /** The escalation levels when the plugins config has no `escalationLevels` section. Default: the built-in ones. */
  defaultLevels?: InstanceSpec[];
  /** The executor instances when the plugins config has no `executors` section. Default: the built-in ones. */
  defaultExecutors?: InstanceSpec[];
  /** The machine instances when the plugins config has no `machines` section. Default: the built-in ones. */
  defaultMachines?: InstanceSpec[];
  /** What job sources are told. Default (tests): no key known, nothing re-runnable. */
  jobSourceContext?: JobSourceContext;
  /**
   * What the machine sources are told. Default executors: the runnable ones this host built. Default
   * target: the attached machine, never probed, so offline.
   */
  machineContext?: Partial<MachineSourceContext>;
  /** What every executor is told (RoleContext['executor']): a client target's link (issue #308). Default: none is reached. */
  executorContext?: ExecutorContext;
  /**
   * What every usage source is told besides the machines (RoleContext['usage-source']): a lane pod's sign-in (issue #1287), the
   * Claude Analytics API key and the Claude accounts (issue #2966). Default: none.
   */
  usageSourceContext?: Pick<UsageSourceContext, 'agentSignIn' | 'analytics'>;
  /**
   * The user's database store of the memory entries (issue #3174 part 3): the built-in `database` memory backend, and what
   * stands in for a backend that cannot run. Default: none, and the memory backend keeps nothing.
   */
  memoryDatabase?: MemoryBackend;
  /** The memory backend key, opened now (issue #3174 part 7): what a backend kept outside the hopper sends. Default: none. */
  memoryKey?: () => string | undefined;
  dataDir: string;
  /** PluginContext.userEnv: what the user's processes add to the daemon's environment; default none. */
  userEnv?: Readonly<Record<string, string>>;
  clock: Clock;
  logger: PluginLogger;
  /** Default: the real kit. */
  kit?: DetectionKit;
  /** Default: BUILTIN_PLUGINS. */
  builtins?: readonly PluginDefinition[];
  /** The recorded agent-call API (issue #3317): each plugin's `agentCall` is recorded through it. Default: none, and nothing is recorded. */
  agentCalls?: import('../domain/agent-calls.ts').AgentCalls;
  /** The disk defaults (issue #2494), read at each list of the machines: each machine takes them where its own options are silent. Default: none. */
  diskDefaults?(): import('../domain/disk-defaults.ts').DiskDefaults | undefined;
  /** How often the plugins config's version is checked; default 5000. */
  intervalMs?: number;
  /** Hears of each change of the job sources after start (issue #356): the instances built now, in the plugins config order. */
  jobSourcesChanged?(built: BuiltJobSource[]): void;
  /**
   * The job sources the hopper adds after the configured ones (issue #1448): one per further connected account. Never part
   * of the plugins config, so never edited or written there. Read at each reload; default: none.
   */
  derivedJobSources?(configured: readonly InstanceSpec[]): InstanceSpec[];
  /** Jobs that need executor `name` (not ended): its removal is refused while any do (issue #142). Default: none. */
  executorInUse?(name: string): string[];
  /** What attaching a machine, or removing one, needs (issues #18, #74). */
  attached?: AttachedEditOptions;
}

export interface PluginHost {
  /** Load plugins, read the plugins config, build the router, detect every plugin, start the watch. */
  start(): Promise<void>;
  /** Stop the plugins config watch and every usage source's background work. */
  stop(): void;
  /** Live: swaps between calls when the plugins config changes. Valid after start(). With no router in the plugins config, the first router that can run here. */
  readonly router: Router;
  routerStatus(): RouterStatus;
  /** Live: the queue-sorter instance now (priority answering for one that cannot run or misbehaves). Valid after start(). */
  readonly queueSorter: QueueSorter;
  /** The escalation levels now, lowest first; one that cannot run escalates every question it gets. Valid after start(). */
  levels(): EscalationLevel[];
  /** The executor instances now, runnable or not; follows the plugins config live (issue #142). Valid after start(). */
  executors(): BuiltExecutor[];
  /** The job source instances now, running, disabled or not; follows the plugins config live (issue #356). Valid after start(). */
  jobSources(): BuiltJobSource[];
  /** Each configured job source that takes the same work as an earlier one (issue #1264), with the name of that one. */
  duplicateJobSources(): ReadonlyMap<string, string>;
  /** Every machine of every machine source, in the plugins config order; follows the plugins config live. One that cannot run lists none. Valid after start(). */
  machines(): MachineSource;
  /** The default escalation machine the plugins config names now, if any (issue #3544: the hopper's own print runs pick it). */
  escalationMachine(): string | undefined;
  /** The usage sources now that run; follows the plugins config live (issue #356). Valid after start(). */
  usageSources(): UsageSource[];
  /** The notifiers now that run (and, once started, did not throw); follows the plugins config live (issue #356). Valid after start(). */
  notifiers(): Notifier[];
  /** The vault backends the plugins config names now (issue #585), each running or why not. Follows it live. */
  vaultBackends(): ConfiguredBackend[];
  /** Live: where the memory entries are kept now (issue #3174 part 3), the database answering for a backend that cannot run or throws. */
  readonly memoryBackend: MemoryBackend;
  /** What monitor plugin `name` reads of `target` now (issue #3231 part 2), unchecked; undefined: none of that name is configured. Throws when it cannot read it. */
  watchMonitor(name: string, target: string): Promise<unknown>;
  /**
   * A new session on the browser server at `endpoint` (in a box or on Kubernetes) through the first browser driver of kind
   * `browser` that runs (issue #3231 part 3), each answer checked and each call timed; undefined: none configured. Throws when
   * the endpoint is no browser server's address, when the instances that could be it cannot run, or when the connect fails.
   */
  browserDriver(browser: UiDriverId, endpoint: string): Promise<BrowserDriver | undefined>;
  /**
   * `request.text` through each gateway that judges its boundary, in config order (issue #3231 part 4); the lines of `keep`
   * (indexes) stay. Undefined: none configured. Throws — fails closed — when one cannot run, throws, hangs or answers out of bounds.
   */
  inspectGateways(request: GatewayRequest, keep: ReadonlySet<number>): Promise<GatewayPass | undefined>;
  /** `request` through each policy that decides its point, in config order (issue #3176 part 19): the first forbid wins; forbidden too when none decides it or one cannot (fails closed). */
  decidePolicy(request: PolicyRequest): Promise<PolicyOutcome>;
  /** Live: the behavior taxonomy the hopper runs on now (issue #3294), the default standing in for one that cannot run. */
  taxonomy(): import('../domain/behavior-taxonomy.ts').BehaviorTaxonomy;
  /** `subject` through each advisor that reviews its kind, in config order (issue #3293); only the instances `names` names, when given. Fails open: an advisor that cannot answer gives no finding and a problem. */
  askAdvisors(subject: AdvisorSubject, names?: readonly string[]): Promise<AdvisorPass>;
  /** `visit` through the UI checks `names` names, in that order (issue #3294 part 5). Fails open: a check that cannot answer gives no finding and a problem. */
  inspectUiChecks: UiInspect;
  /** The Signal format the plugins config names `name`, guarded (issue #3294 part 6); or why none runs. */
  signalFormat(name: string): SignalFormatPlugin | { problem: string };
  /** The change classifier the plugins config names `name`, guarded (issue #3294 part 7): one not there or that cannot run classifies every change as sensitive. */
  changeClassifier(name: string): GuardedClassifier;
  /** Start every notifier with the event feed; one whose start throws is dropped with its reason. Once; a notifier built later starts with this feed. */
  startNotifiers(events: NotifierEvents): void;
  /** Stop every started notifier, awaiting in-flight work; none is started after. Once; never throws. */
  stopNotifiers(): Promise<void>;
  /** POST /ui/api/notifiers (issue #378): a running notifier's action, by instance name. Never throws. */
  notifierAction(name: string, action: NotifierAction): Promise<NotifierActionOutcome>;
  /** The attached machines the machine-source instances name now, those whose options are valid (design.md "Attached machines", issue #74). */
  targets(): AttachedMachine[];
  /** GET /api/machines/config. Valid after start(). */
  machinesConfig(): Promise<MachinesConfig>;
  /** POST /ui/api/machines: attach an ssh target; resolves once the plugins config is reloaded. */
  editMachines(e: MachineEdit): Promise<MachineEditOutcome>;
  /** POST /ui/api/machines/host-key (issue #293): the host key a new ssh target would be pinned to; nothing written. */
  machineHostKey(ssh: string): Promise<HostKeyOfferOutcome>;
  /** POST /ui/api/machines/defaults (issue #142): the plugins config `machineDefaults:`. */
  editMachineDefaults(e: MachineDefaultsEdit): Promise<MachineEditOutcome>;
  /** POST /client/join (issue #308): a machine joining as a client target; resolves once the plugins config is reloaded. */
  joinMachine(j: MachineJoin): Promise<{ ok: true; machine: string } | { ok: false; error: string }>;
  /** A job pod's machine removed (issue #1283); none is no change. Rejects when the plugins config could not be written. */
  leavePod(pod: string): Promise<void>;
  report(): PluginsReport;
  /** the plugins config `routing:` now (none when absent; the last good list on an invalid config). */
  routingRules(): RoutingRule[];
  /** The machine ids running now (every machine-source instance that runs): what intake routes to. */
  machineIds(): string[];
  /** The machine names in the plugins config as loaded (issue #919); undefined while the config has an error. */
  configuredMachineIds(): string[] | undefined;
  /** GET /api/routing. */
  routing(): RoutingReport;
  /** POST /ui/api/routing: the whole list; applied (re-read) before it resolves. */
  editRouting(e: RoutingEdit): Promise<RoutingEditOutcome>;
  /** Re-read the plugins config now, whatever its version; resolves when the router is in place. */
  reload(): Promise<void>;
  /** A UI edit of the plugins config, or a rescan; resolves once the change is in place. */
  edit(e: PluginsEdit): Promise<PluginsEditOutcome>;
}
