// The plugin SDK: every type a plugin is written against (design.md "Plugin contract").
// Out-of-tree plugins import it type-only as `hopper/plugin` (package.json `exports`), which
// type stripping erases, so a plugin needs nothing of hopper at runtime. Types only here.
import type { DoneCriterion } from '../domain/conditional-skills.ts';
import type { z } from 'zod';
import type { IntakeContext, IntakeTrust } from '../domain/intake.ts'; import type { SignalRepository } from '../domain/signals.ts';
import type {
  AnswerRequest, Clock, ConnectedAccountTokens, EscalationLevel, ExecutionContext, ExecutionOutcome, Executor, JobSource, LevelAgent, LevelReply,
  MachineSource, Notifier, NotifierEvents, QueueEntry, QueueSorter, ReviewReply, ReviewRequest, Router, SourceItem, SourceReport, SourceSignal, UsageSource,
} from '../domain/ports.ts';
import type { VaultBackend } from '../domain/vault.ts';
import type { MemoryBackend } from '../domain/repo-memory.ts';
import type { Monitor, MonitorField, MonitorObservation } from '../domain/plugin-monitors.ts';
import type { BrowserDriverPlugin } from '../domain/plugin-browser-drivers.ts'; import type { Gateway, GatewayBoundary, GatewayRemoval, GatewayRequest, GatewayVerdict } from '../domain/plugin-gateways.ts'; import type { Policy, PolicyDecision, PolicyEntity, PolicyPoint, PolicyRequest } from '../domain/plugin-policies.ts'; import type { Advisor, AdvisorFinding, AdvisorFocus, AdvisorPersona, AdvisorReference, AdvisorReview, AdvisorSubject, AdvisorSubjectKind } from '../domain/plugin-advisors.ts'; import type { BehaviorTaxonomy, TaxonomyPlugin } from '../domain/behavior-taxonomy.ts'; import type { UiCheck, UiCheckResult, UiCheckState, UiCheckVisit } from '../domain/plugin-ui-checks.ts'; import type { FormatRead, SignalFormatPlugin } from '../domain/plugin-signal-formats.ts'; import type { ChangeClassifier, ChangeVerdict, GuardedClassifier } from '../domain/plugin-change-classifiers.ts'; import type { ChangedLines, ChangeKind } from '../domain/change-kinds.ts'; import type { SignalDelivery } from '../domain/signal-webhook.ts';
import type { BrowserDriver, UiAction, UiElement, UiObservation } from '../domain/ui-audit-graph.ts';
import type { HarnessAdapter } from '../domain/usage-events.ts';
import type { CollectedCall, UsageCollected, UsageCollector } from '../domain/usage-collectors.ts';
import type { CommandBoxes } from '../domain/sandboxes.ts';
import type { HerdrInstall } from '../domain/herdr-install.ts';
import type { InfraPlanNotice } from '../domain/infra-watchers.ts';
import type { ClientTransport } from '../executors/client.ts';
import type { SshAuth } from '../executors/ssh.ts';
import type { Account, Advice, DailyUsageRead, ChangeRule, AdviceAction, AttachedMachine, Detection, OptionChoice, DomainEvent, Job, MachineSnapshot, NotifierActionResult, PreSortReject, Question, QuestionAttempt, RaisedBy, Role, ToolSignIn, UsageReading } from '../domain/types.ts';
import type { Rejection } from '../domain/rejection.ts';
import type { IssueGraphRepository } from '../domain/issue-graph.ts';
import type { GitHubListingRepository } from '../domain/github-listing.ts';
import type { GitHubOutboxRepository } from '../domain/github-outbox.ts';
import type { GitMirrors } from '../git-mirror/mirrors.ts';
import type { GitLabAccount } from '../gitlab/account.ts';

export type {
  CollectedCall, UsageCollected, UsageCollector, HarnessAdapter, Advice, AdviceAction, AnswerRequest, AttachedMachine, Clock, ConnectedAccountTokens, Detection, DomainEvent, EscalationLevel, ExecutionContext, LevelAgent, LevelReply,
  ExecutionOutcome, Executor, InfraPlanNotice, Job, JobSource, MachineSnapshot, MachineSource, Notifier, NotifierActionResult, NotifierEvents, PreSortReject, Question, QuestionAttempt, QueueEntry, RaisedBy,
  QueueSorter, ReviewReply, ReviewRequest, Role, Router, SourceItem, SourceReport, SourceSignal, ToolSignIn, UsageReading, UsageSource, VaultBackend, MemoryBackend, Monitor, MonitorField, MonitorObservation, BrowserDriverPlugin, BrowserDriver, UiAction, UiElement, UiObservation, Gateway, GatewayBoundary, GatewayRemoval, GatewayRequest, GatewayVerdict, Policy, PolicyDecision, PolicyEntity, PolicyPoint, PolicyRequest, BehaviorTaxonomy, TaxonomyPlugin,
  Advisor, AdvisorFinding, AdvisorFocus, AdvisorPersona, AdvisorReference, AdvisorReview, AdvisorSubject, AdvisorSubjectKind,
  UiCheck, UiCheckResult, UiCheckState, UiCheckVisit,
  FormatRead, SignalDelivery, SignalFormatPlugin,
  ChangeClassifier, ChangeVerdict, ChangedLines, ChangeKind,
};

/** What `detect` may use. Cheap; never a paid model call; never runs a GUI binary. */
export interface DetectionKit {
  /** Absolute path of an executable on PATH (or the path itself if absolute and executable). */
  which(bin: string): Promise<string | undefined>;
  /** First line of `bin args` stdout (default `--version`), or undefined on failure or after 5 s. CLIs only. */
  version(bin: string, args?: string[]): Promise<string | undefined>;
  /** Whether `bin args` exits 0 within 5 s (output discarded). CLIs only. */
  succeeds(bin: string, args: string[]): Promise<boolean>;
  exists(path: string): Promise<boolean>;
  /** Whether this process can read `path`. */
  readable(path: string): Promise<boolean>;
  /** All of `bin args` stdout, with `input` on stdin, or undefined on failure or after 5 s. CLIs only. */
  output(bin: string, args: string[], input: string): Promise<string | undefined>;
  /** Whether `python -c "import <module>"` succeeds. */
  pythonImports(python: string, module: string): Promise<boolean>;
  /** A value the runtime gives, as PluginContext.env. */
  env(name: string): string | undefined;
  /** The runtime's name for secret `name`, as PluginContext.secretName. */
  secretName(name: string): string;
}

export interface PluginLogger {
  info(line: string): void;
  warn(line: string): void;
}

/** Given to every plugin's `create`. */
export interface PluginContext {
  clock: Clock;
  logger: PluginLogger;
  /** hopper's data dir (next to its database). */
  dataDir: string;
  /** This plugin's own scratch dir (`<dataDir>/plugin-data/<id>`), created before `create`. */
  scratchDir: string;
  /** The instance's name in the plugins config. A job source and a machine source are known by it. */
  instanceName: string;
  /**
   * A value the runtime gives: the variable `name`, or the mounted file the variable `<name>_FILE`
   * names, read at each call. Where every secret comes from (design.md "Secrets"); throws when both are
   * set or the file cannot be read.
   */
  env(name: string): string | undefined;
  /**
   * The runtime's name for secret `name`: the user's secret prefix and the name (issue #158), so
   * `HOPPER_USER_<ID>_<name>` for a user added later. What to tell the person to set; `env` reads it.
   */
  secretName(name: string): string;
  /**
   * What the user's processes add to the daemon's environment (issue #158): the gh and claude CLIs'
   * config dirs (`GH_CONFIG_DIR`, `CLAUDE_CONFIG_DIR`) of a user added later; empty for the first
   * user. A part that starts a process on this machine starts it with these over `process.env`.
   */
  userEnv: Readonly<Record<string, string>>;
  /**
   * How the hopper proves itself to an ssh target (design.md "Target authentication"), asked at each connection: its
   * key, the pinned host keys, and the acting person ssh certificate of the connection (issue #3149 part 5).
   */
  sshAuth(): SshAuth;
  /**
   * One model call, recorded (issue #3317, docs/plugins.md "Agent and model calls"): the prompt to the local, signed-in
   * `claude` CLI in print mode, locked down (no tools, no MCP, no session), its answer bound to `jsonSchema`. The hopper keeps
   * an agent-call record of it — caller `plugin:<id>`, the prompt and the answer scrubbed of secrets, tokens, cost, time and
   * outcome —, as an admin's Settings allow. Never throws: a call that fails answers `{ error }`.
   */
  agentCall(ask: PluginAgentCallAsk): Promise<PluginAgentCallAnswer>;
  /**
   * A model call the plugin makes itself, recorded (issue #3319, docs/plugins.md "Agent and model calls"): only for a call
   * `agentCall` cannot make, such as a process of the plugin's own that asks a model (the gate router's shim). The hopper keeps
   * a `started` record, runs `run`, and completes the record with what it answers — caller `plugin:<id>`, the prompt and the
   * answer scrubbed of secrets, the model, the cost, the time and the outcome. Answers `run`'s value; a throw of `run` is
   * recorded and thrown again. With `ask.tier` (issue #3329), the agent routes pick the agent (caller `plugin:<id>`, else
   * `plugin:*`): `run` gets it and makes its call with that model and effort; a run that fails runs once more on the route's
   * fallback, when it has one.
   */
  recordCall<T>(ask: PluginRecordAsk, run: (signal: AbortSignal, agent?: PluginRoutedAgent) => Promise<PluginRecordAnswer<T>>): Promise<T>;
}

/** The agent the agent routes picked for a plugin's own call (`recordCall` with a tier): the model and effort to ask for. */
export interface PluginRoutedAgent { model?: string; effort?: string }

/**
 * What a plugin's own model call is (`PluginContext.recordCall`): its prompt (what the model is asked, with the facts it is
 * given), the agent CLI or provider and the model it asks, how long it may take (default 1 800 000), and where it belongs.
 * `tier` (issue #3329): `cheap` or `strong`, for a call on the local `claude` CLI (harness `claude-code` or none): the agent
 * routes pick its agent, and `model` and `effort` are the plugin's own wish, used only where the route names none.
 */
export interface PluginRecordAsk {
  prompt: string; harness?: string; provider?: string; model?: string; effort?: string; timeoutMs?: number; tier?: 'cheap' | 'strong';
  jobId?: string; repo?: string; issue?: string; project?: string; signal?: AbortSignal;
}

/**
 * What the call answered: `value`, what `recordCall` answers; `text`, the answer as the record keeps it; `error` and `outcome`
 * when it failed (default `error` when `error` is set, else `answered`); the model that served it and the cost where known.
 */
export interface PluginRecordAnswer<T> {
  value: T; text?: string; error?: string; outcome?: 'answered' | 'error' | 'timeout' | 'cancelled'; model?: string; costUsd?: number;
}

/**
 * A plugin's model call (`PluginContext.agentCall`). `jsonSchema`: the literal draft-07 JSON Schema of the answer, an object.
 * `jobId`, `repo` (`owner/name`), `issue`, `project`: where the call belongs, when it is made for one job. `timeoutMs`:
 * default 180000. `tier` (issue #3329): `cheap` (default) or `strong`; the hopper's agent routes (Settings → Agent routes,
 * caller `plugin:<id>`, else `plugin:*`) pick the agent for it. `model` and `effort`: the plugin's own wish, used only where
 * the route names none; with no model anywhere, the tier's (`haiku`, `sonnet`).
 */
export interface PluginAgentCallAsk {
  prompt: string; tier?: 'cheap' | 'strong'; model?: string; effort?: string; jsonSchema: Record<string, unknown>; timeoutMs?: number;
  jobId?: string; repo?: string; issue?: string; project?: string; signal?: AbortSignal;
}

/** Its answer: the schema-valid output with the model that served it and the cost in USD where the CLI said it, or why not. */
export type PluginAgentCallAnswer = { output: Record<string, unknown>; model?: string; costUsd?: number } | { error: string };

/**
 * A job source instance: the source the sync loop runs, with its own cadence — or, when its options
 * switch it off, only a `disabled` entry in /api/sources. `source.name` must be the instance name.
 */
export type JobSourceInstance =
  | { source: JobSource; pollMs: number }
  | { disabled: { kind: string; detail: Record<string, unknown> } };

/**
 * What each role's `create` returns. The core names the instance after the plugins config (`name` is
 * overridden: jobs name an executor instance, a question's stage names an escalation-level
 * instance), validates every level's reply, and fails closed on it.
 */
export interface RoleInstance {
  router: Router;
  'queue-sorter': QueueSorter;
  'escalation-level': EscalationLevel;
  executor: Executor;
  'job-source': JobSourceInstance;
  'machine-source': MachineSource;
  'usage-source': UsageSource;
  notifier: Notifier;
  'vault-backend': VaultBackend;
  'memory-backend': MemoryBackend;
  monitor: Monitor;
  'browser-driver': BrowserDriverPlugin;
  gateway: Gateway;
  policy: Policy;
  taxonomy: TaxonomyPlugin;
  advisor: Advisor;
  'ui-check': UiCheck;
  'signal-format': SignalFormatPlugin;
  'change-classifier': ChangeClassifier;
}

/**
 * What each role adds to the context. A job source learns which source keys already have jobs; a machine
 * source learns the executors registered when it is asked; a usage source and an escalation level find a machine.
 */
export interface RoleContext {
  router: object;
  'queue-sorter': object;
  'escalation-level': EscalationLevelContext;
  executor: ExecutorContext;
  'job-source': JobSourceContext;
  'machine-source': MachineSourceContext;
  'usage-source': UsageSourceContext;
  notifier: object;
  'vault-backend': object;
  'memory-backend': MemoryBackendContext;
  monitor: object;
  'browser-driver': object;
  gateway: object;
  policy: object;
  taxonomy: object;
  advisor: object;
  'ui-check': object;
  'signal-format': object;
  'change-classifier': object;
}

/**
 * What a memory backend learns (issue #3174 part 3): the user's database store of the memory entries, which the built-in
 * `database` backend is, and which stands in for any backend that cannot run or throws.
 */
export interface MemoryBackendContext {
  memoryDatabase: MemoryBackend;
  /**
   * The memory backend key (issue #3174 part 7), opened now from the user's system secret `memory-backend-key`, for a backend
   * kept outside the hopper; undefined when none is set. Throws when it cannot be opened. Absent: none.
   */
  memoryKey?(): string | undefined;
}

/** A machine by its id, as the machine sources list it now (absent: not configured, or its source cannot run); and all of them. */
export interface MachineLookup {
  machine(id: string): Promise<MachineSnapshot | undefined>;
  /** Every machine the machine sources list now: a part that names no machine picks one of them (issue #442). */
  machines(): Promise<MachineSnapshot[]>;
}

/** What an escalation level learns: the machines, the default escalation machine of the plugins config (issue #442), read at each call, and how to reach a client target (issue #482). */
export interface EscalationLevelContext extends MachineLookup, Pick<ExecutorContext, 'client'> {
  escalationMachine(): string | undefined;
}

/**
 * What a usage source learns: a machine, so a source can read the account of that machine (issue #139),
 * and how to reach it when it is a client target (issue #366). An escalation level learns the machine
 * too, so it can run on its designated machine (issue #150).
 */
export type UsageSourceContext = MachineLookup & Pick<ExecutorContext, 'client'> & {
  /**
   * The agent's sign-in a read on `machine` runs with (issue #1287, design.md "The agent's sign-in in a lane pod"): a lane
   * pod's user's setup token, as its jobs start with; none on any other machine, which keeps its own sign-in; or why not.
   * Absent: none.
   */
  agentSignIn?(machine: string): Promise<{ variable: string; value: string } | { none: true } | { refused: string }>;
  /** What the `claude-analytics` usage source reads with (issue #2966). Absent: no key, no account. */
  analytics?: AnalyticsContext;
};

/** The user's Claude Analytics API key and the Claude accounts of this hopper's machines (issue #2966, design.md "Daily usage"). */
export interface AnalyticsContext {
  /** The key, opened now from the user's system secret `claude-analytics-key`; undefined when none is set. Throws when it cannot be opened. */
  key(): string | undefined;
  /** The Claude accounts the other usage sources read now: the accounts whose daily usage is kept. Never a token. */
  accounts(): Account[];
  /** Keeps a read's days for the trend (issue #2966 part 4, `daily_usage`): the matched accounts' counts only. */
  keep?(read: DailyUsageRead): void;
}

/**
 * What a machine source learns: the executors registered when it is asked, and how the hopper reaches
 * an attached machine (design.md "Attached machines", issue #74) — a source listing it, online while
 * its probe says so, probed in the background. One machine keeps its probe while only its lanes,
 * executors or label change.
 */
/** What an executor learns (issue #308): how to reach a client target, by its machine id; undefined when no client target has it. */
export interface ExecutorContext extends Partial<Pick<MachineLookup, 'machine'>> {
  client(machine: string): ClientTransport | undefined;
  /** Job pods (issue #1283): what a pod per job needs of the hopper. Absent: no job pod can join this hopper. */
  pods?: JobPodHost;
  /** A container target's command boxes, through the sandbox module (issue #865). Absent: this hopper starts none. */
  boxes?: CommandBoxes;
  /** The herdr install pack for a machine, by its id (issue #3483): what a refusal for no herdr names. Absent: none. */
  herdrInstall?(machine: string): Promise<HerdrInstall>;
}

/** What the hopper does for a job pod (issue #1283, design.md "Job pods on Kubernetes"). */
export interface JobPodHost {
  /** A fresh join code for the user, naming the pod: the pod joins once with it, as a machine only its job runs on. */
  join(pod: string): string;
  /** Removes the machine the pod joined as; none is no error. */
  leave(pod: string): Promise<void>;
  /** The hopper's instance id: the label that makes a pod this hopper's. */
  instanceId(): string;
  /**
   * The job's user's vault secret `name` for the job's pod (issue #1287): a Claude setup token the pod's panes sign in
   * with; `none` when the user holds no such secret; or why the vault refuses it. Absent: no vault, nothing is given.
   */
  agentCredential?(ask: { name: string; pod: string; job: string }): Promise<{ name: string; value: string } | { none: true } | { refused: string }>;
}

export interface MachineSourceContext {
  executors(): string[];
  target(machine: AttachedMachine): MachineSource;
}

export interface JobSourceContext {
  /** Of these source keys, those that already have a local job. */
  knownKeys(keys: string[]): Set<string>;
  /** Of these source keys, those whose newest job may be re-run. */
  rerunnable(keys: string[]): Set<string>;
  /**
   * Of these source keys, those whose newest job was rejected (issue #387): when, and the assignee it was
   * taken for — so a source does not take a rejected item again until it is handed to the user again.
   */
  rejections(keys: string[]): Map<string, Rejection>;
  /** The user's connected GitHub account (issue #214): who it is, and a token for a call. */
  connectedAccounts: ConnectedAccountTokens;
  /** The user's GitLab account (issue #1448 part 2): its status and the issues of its picked projects. Absent: none here. */
  gitlabAccount?: GitLabAccount;
  /** For the source of this instance name: claim holders, the intake migration and intake events (issue #440); undefined: none kept. */
  intake(sourceName: string): IntakeContext | undefined;
  /** The user's trusted actors and approved requests (issue #652): what an item's origin is judged by. */
  intakeTrust: IntakeTrust;
  /** The user's Signals (issue #3164 part 3): what a signal source lists and offers. Absent: none kept here. */
  signals?: Pick<SignalRepository, 'withPrefix' | 'byKey' | 'setTrust'>;
  /**
   * Keeps an item of a signal source that reads a service (issue #3164 part 12, an MCP tool's) as a pending Signal of `kind`,
   * once per its id. Absent: none kept here.
   */
  keepSignal?(source: string, kind: string, delivery: import('../domain/signal-webhook.ts').SignalDelivery): { signal: import('../domain/signals.ts').IntakeSignal; replayed: boolean };
  /** Calls a tool of a Streamable HTTP server of the user's MCP registry (issue #3164 part 12). Absent: none. */
  mcpTools?: import('../domain/signal-mcp.ts').McpToolCaller;
  /** The user's Signal rules (issue #3164 part 4), read at each call. Absent: none. */
  signalRules?: () => readonly import('../domain/signal-rules.ts').SignalRule[];
  /** Whether a job on this repository (`owner/repo`) may merge its own pull request: the user's yolo mode (issue #579), read at each call. */
  yoloMode(repo: string): boolean;
  /** Whether the hopper merges nothing in this repository (issue #2752): none of the job repositories, and yolo mode not named on for it. Absent: never. */
  needsMerge?(repo: string): boolean;
  /** A repository's landing branch (issue #1143): its landing batch setting (issue #1142), read at each call; undefined: no landing batches. */
  landingBranch?(repo: string): string | undefined;
  /** A repository's head branch deletion (issue #2914): on or off, and the branches it never deletes. Read at each call. Absent: nothing is deleted. */
  headBranches?(repo: string): { on: boolean; keep: string[] };
  /** The change rule of this repository (issue #1076): what kind of change a pull request is, and each kind's merge gate. Read at each call. */
  changeRule(repo: string): ChangeRule;
  /** The change classifier instance `name`, guarded (issue #3294 part 7): what a change rule's `classifier` names. Absent: the built-in classification only. */
  changeClassifier?(name: string): GuardedClassifier;
  /** The artifacts a job made (issue #673): each one's id and the URL of the issue it is linked to. */
  jobArtifacts(jobId: string): { id: string; issue?: string }[];
  /** The pull requests a job opened through the hopper's GitHub proxy (issue #2510), their URLs, the newest first. Absent: none. */
  jobOpenedPullRequests?(jobId: string): string[];
  /** The done criteria of the conditional skills a job got (issue #1924), by skill: what the done check verifies itself. Absent: none. */
  jobDoneCriteria?(jobId: string): { skill: string; done: DoneCriterion[]; paths?: string[] }[];
  /** The deletes a job's issue allows by resource address (issue #1924 part 2), from the text it runs. Absent: none. */
  jobAllowedDeletes?(jobId: string): string[];
  /** Why a delivery hold holds a job's change (issue #2775 part 7): yolo mode does not merge it. Absent or undefined: none. */
  jobDeliveryHold?(jobId: string): string | undefined;
  /** The user's issue graph (issue #437): a source keeps the place of each issue it sees there. Store only. */
  issueGraph: Pick<IssueGraphRepository, 'record' | 'lastRead'>;
  /** The user's listing cache (issue #985): each repository's latest repository listing. Absent: a source keeps it in memory. */
  githubListings?: GitHubListingRepository;
  /** The user's GitHub outbox (issue #1238): the GitHub changes people's actions asked for, until sent. Absent: a source keeps it in memory. */
  githubOutbox?: GitHubOutboxRepository;
  /** The user's mirrors of the job repositories (issue #858): whether a pull request has conflicts, as git says. Absent: none. */
  gitMirrors?: GitMirrors;
}

export type { OptionChoice };

/** The zod the core passes to `options` — authors need not import zod. */
export type Zod = typeof z;

/**
 * One plugin: one ES module whose default export is this. `O` is the validated options type;
 * with `satisfies PluginDefinition<'router'>` it is inferred loosely (`any`).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- options are whatever the plugin's own schema says
export interface PluginDefinition<R extends Role = Role, O = any> {
  /** Unique; a custom id equal to a built-in id is refused. Lowercase, digits, dashes. */
  id: string;
  role: R;
  /** One line for /api/plugins and the UI. */
  describe: string;
  /**
   * The plugin's own version (issue #3231): 1-64 characters, no spaces, such as `1.4.0`. Shown in /api/plugins and the
   * UI as the code its instances run. Absent: none declared.
   */
  version?: string;
  /**
   * The plugin contract version it is written for (design.md "One plugin model"): `1` now. One newer than this hopper's,
   * or older than the oldest it runs, is refused at load and at a store install. Absent: it runs in compatibility mode,
   * as the oldest contract, and the UI says so.
   */
  contract?: number;
  /**
   * Options schema built from the core's zod. Absent → no options. Validated before detect and
   * create. Mark every option naming a program, its arguments, a working directory, an
   * interpreter, a sourced file, or where a credential is read or sent with `.meta({ commandBearing: true })`: the UI edits it
   * like any option and says what it is (design.md "UI and mutation", issue #198).
   */
  options?: (z: Zod) => z.ZodType<O>;
  /** Can it run here, with these options? */
  detect(sys: DetectionKit, options: O): Promise<Detection>;
  /**
   * Option choices: the values an option may take, read from the system (the models a CLI offers),
   * by option name. The UI offers them instead of a typed value. Run at start and on rescan; same
   * limits as `detect`. Absent, empty or throwing → the options are typed.
   */
  choices?(sys: DetectionKit): Promise<Record<string, OptionChoice[]>>;
  /**
   * A job source's (issue #1264): whether two instances of this plugin, with these parsed options, take the same work, so a
   * second is refused and one already configured shows as a duplicate. False when either is off. Absent: never.
   */
  sameWork?(a: O, b: O): boolean;
  /**
   * An executor's (issue #3019 part 7, design.md "Usage events"): the harness adapter that reads the harness it runs — the
   * harness's name and where its model calls come from (`log`, `print`). Its executor reports each turn's token use, with
   * its calls, through `ExecutionContext.tokenUse` under that harness name; the hopper keeps them as usage events. Absent:
   * its jobs show as unmetered, and no usage event is kept for them. Only an executor may declare one.
   */
  harness?: HarnessAdapter;
  create(ctx: PluginContext & RoleContext[R], options: O): RoleInstance[R] | Promise<RoleInstance[R]>;
}
