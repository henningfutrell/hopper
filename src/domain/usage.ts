// Usage and accounts on the wire (design.md "Usage and accounts (issue #18)"): what a usage source
// says beside its readings, the usage report, and who each part acts as. Re-exported by types.ts.
import type { LastAccount, MachineId } from './types.ts';

/** One usage budget reading. `used`/`limit` share a unit; `unit` names it. */
export interface UsageReading {
  source: string;
  /** Machine the budget constrains; absent = applies to every machine. */
  machineId?: MachineId;
  /** Executor instances whose jobs the budget limits (one agent framework's, as a rule); absent = every job. */
  executors?: string[];
  used: number;
  limit: number;
  unit: string;
  /** ISO time the window resets, if known. */
  resetsAt?: string;
  /** The usage window it measures, as the source names it (`session`, `week`, `week (Fable)`); absent = the source's one budget. */
  window?: string;
  /** Shown, never throttling: it limits one model only (glossary "Informational reading"); decider step 1 skips it. */
  informational?: true;
  /**
   * An account day budget (issue #2966, glossary): what the source's account spent today against the source's `dayCostUsd`.
   * It never stops a machine: at the cap or over it, its jobs go to the soft lanes; below it, it throttles nothing.
   */
  dayBudget?: true;
  at: string;
}

/** How the decider paces usage against each usage window's reset (issue #373, design.md "Usage pacing"). */
export interface UsagePacing {
  /** The burn window: within this many ms of a week window's reset, it stops throttling unless spent. 0: off. */
  burnWindowMs: number;
  /** Reset-aware placement: pick the machine with the most placement pressure first. */
  resetAwarePlacement: boolean;
  /** The critical priority: a job at or above it that fits nowhere may take one lane over the cap. 0: off. */
  criticalPriority: number;
}

/** Who a part acts as on an outside service (glossary "Account"). Facts only: never a token or a key. */
export interface Account {
  /** The outside service: `claude`, `github`. */
  service: string;
  /** The email or login it acts as; absent while not known. */
  identity?: string;
  /** Plain facts: plan, organization, sign-in method; for a GitHub App, the app and its installation repos. */
  detail: Record<string, string | string[]>;
  /** Why the identity is not known or not in use (not logged in, paused, disabled). */
  problem?: string;
  /** The tool read that it is signed in as nobody (issue #1128): a sign-in is needed, not a fix. */
  signedOut?: true;
  /** When the tool says its sign-in ends (issue #1211), ISO; absent: the tool gives no time (`claude auth status` gives none). */
  expiresAt?: string;
}

/**
 * A usage source whose tool on a machine reads signed out (issue #1128 part 5, design.md "Failover to signed-in machines"):
 * the decider places no new job of its executors there.
 */
export interface SignedOutTool {
  machineId: MachineId;
  /** The usage source that read it. */
  source: string;
  /** The account's service: `claude`. */
  service: string;
  /** The executors whose jobs it keeps off the machine (the source's `executors`); absent: every job. */
  executors?: string[];
}

/**
 * A usage source with no reading now (issue #2919): its read failed, it is not read yet, or its readings went stale. What
 * it limits is not known, never 0%: on its machine (every machine, when it names none) the jobs of its executors (every
 * job, when it names none) are in the `unknown` band unless another reading limits them.
 */
export interface UnreadUsage {
  source: string;
  machineId?: MachineId;
  executors?: string[];
}

/** An account and the part that uses it: one entry of `GET /api/accounts`. */
export interface PartAccount extends Account {
  role: 'usage-source' | 'job-source';
  /** The instance name in the plugins config. */
  instance: string;
}

/** What a usage source says about itself beside its readings (`UsageSource.state`). */
export interface UsageSourceState {
  /** When it last read its budgets. */
  refreshedAt?: string;
  /** Why it has no readings now: not read yet, unavailable, stale. */
  problem?: string;
  /** Who it reads the budgets for. */
  account?: Account;
  /** When it last read the account (issue #1128): each read, with or without readings. */
  accountReadAt?: string;
  /** The executor instances whose jobs its budgets limit; absent: every job. */
  executors?: string[];
  /** It can start its tool's sign-in on its machine (issue #1128, design.md "Tool sign-in"). */
  signIn?: true;
  /** Its account day budget (issue #2966): the most estimated cost, in US dollars, its account's jobs may spend in one UTC day before they go to the soft lanes. Absent: off. */
  dayCostUsd?: number;
  /**
   * An informational source (issue #2966, glossary "Informational source"): its readings never limit a job, so with none
   * its usage is not unknown (`unreadUsageOf` skips it).
   */
  informational?: true;
  /** What a person must set before it can read (issue #2966): `analytics key not configured: …`. A state, not a problem. */
  notConfigured?: string;
  /** Its last read of daily usage (issue #2966, `claude-analytics`): absent for every other source. */
  daily?: DailyUsageRead;
  /**
   * The meter its account resolved to (issue #2966, glossary "Meter", claude-plan's option `meter`): `analytics`, an account
   * with no usage limits, metered by spend; `live`, its usage windows. Absent: not resolved yet, or a source with no meter.
   */
  meter?: ResolvedMeter;
}

/** What a usage source's meter resolves to (issue #2966): its `auto` is resolved by the account's plan. */
export type ResolvedMeter = 'live' | 'analytics';

/**
 * One Claude account's Claude Code use on one UTC day, as the Claude Enterprise Analytics API gives it (issue #2966, glossary
 * "Daily usage"). Counts only: never a name, a user id or another account's row.
 */
export interface DailyUsage {
  /** The Claude account it is of: the email its usage source reads (`claude auth status`). */
  account: string;
  /** The UTC day, `YYYY-MM-DD`. */
  date: string;
  /** Cost in US cents, after discounts and before credits. */
  costCents: number;
  tokens: { input: number; output: number; cacheRead: number; cacheCreation: number };
  sessions: number;
  commits: number;
  pullRequests: number;
  linesAdded: number;
  linesRemoved: number;
  /** Edit, write and notebook tool actions a person accepted or rejected. */
  toolActions: { accepted: number; rejected: number };
}

/** One read of daily usage (issue #2966): the day read, each account matched, and each account no row matched. */
export interface DailyUsageRead {
  /** The UTC day read, `YYYY-MM-DD`: yesterday, or the newest day the API has. */
  date: string;
  days: DailyUsage[];
  /** The Claude accounts of this hopper's machines that no user of the organization matched by email: shown as such, never hidden. */
  unmatched: string[];
}

/**
 * The user's analytics key (issue #2966, glossary "Analytics key"), as Usage shows it: set or not, its last 4 characters,
 * who set it and when. Never the key. `problem`: why no key can be kept or opened now.
 */
export interface AnalyticsKeyView {
  set: boolean;
  last4?: string;
  setAt?: string;
  setBy?: string;
  problem?: string;
}

/** An endpoint of the Analytics API the `claude-analytics` source reads (issue #3311). */
export type AnalyticsEndpoint = 'users' | 'cost' | 'usage';

/** One endpoint's answer to a key check or a test read (issue #3311): its status, and the rows on its page. Never a row. */
export interface AnalyticsEndpointCheck {
  endpoint: AnalyticsEndpoint;
  path: string;
  ok: boolean;
  /** The HTTP status it answered; absent: no answer (a network error, a timeout). */
  status?: number;
  /** The rows on the page it answered, parsed as the source parses them. */
  rows?: number;
  /** Why not ok, never with the key. */
  problem?: string;
}

/** The test read of the analytics key (issue #3311): the key's view and each endpoint's answer. */
export interface AnalyticsKeyTest extends AnalyticsKeyView { test: AnalyticsEndpointCheck[] }

/** A usage source in `GET /api/usage`: its instance name and state. */
export interface UsageSourceReport extends UsageSourceState {
  name: string;
}

/**
 * The usage window that sets a lane effect's band (issue #2169): the most used of the readings in the highest band.
 * `burning`: a week window in its burn window, whose hard limit is 100% (issue #373).
 */
export interface UsageThrottle {
  source: string;
  /** As the reading names it (`session`, `week`); absent: the source's one budget. */
  window?: string;
  usedFrac: number;
  burning?: true;
  /** An account day budget (issue #2966): `usedFrac` is the day's spend over its cap. */
  dayBudget?: true;
}

/**
 * A lane effect's band: `free` below the soft limit, `soft` to the hard limit, `hard` at it, `offline`; `unknown` (issue
 * #2919): a usage source that limits the jobs has no reading now and no other reading limits them — the soft lanes only.
 */
export type UsageBand = 'offline' | 'free' | 'soft' | 'hard' | 'unknown';

/** What usage does to the jobs of one executor on a machine: the readings that limit that executor. */
export interface ExecutorLaneEffect {
  executor: string;
  usedFrac: number;
  /** The most lanes its jobs may hold there. */
  cap: number;
  band: UsageBand;
  /** The window that sets the band; absent: no reading throttles. */
  throttle?: UsageThrottle;
  /** Band `unknown` (issue #2919): the usage sources that limit its jobs and have no reading now. */
  unknown?: string[];
}

/**
 * What usage does to one machine's lanes now: the decider's steps 1 and 2 over the current readings.
 * The machine's own figures are its least limited executor's: lanes stay open while any of its
 * executors may run.
 */
export interface MachineLaneEffect {
  machineId: string;
  label: string;
  online: boolean;
  maxLanes: number;
  /** Max of used/limit over the readings that throttle this machine; 0 with band `unknown`: no reading, not 0% used. */
  usedFrac: number;
  /** The lane cap: maxLanes below the soft limit, the soft lanes (at most maxLanes) from it to the hard limit, 0 at the hard limit or offline. */
  cap: number;
  band: UsageBand;
  /** The window that sets the band (issue #2169); absent: no reading throttles. */
  throttle?: UsageThrottle;
  /** Band `unknown` (issue #2919): the usage sources that limit it and have no reading now. */
  unknown?: string[];
  /** Per executor the machine runs, in its order. */
  executors: ExecutorLaneEffect[];
  /** The machine's own usage limits (issue #1860): the user's usage limits do not change its lane cap. Absent: the user's apply. */
  usageLimits?: UsageLimitPair;
}

/**
 * The usage limits (issue #522): the usage fraction where a machine's lanes drop to the soft lanes (soft) and where it
 * starts nothing (hard). `softLanes` (issue #2091): the lanes a machine keeps from soft to hard, at most its maxLanes;
 * absent: the user's soft lanes for a machine's own limits, else 1.
 */
export interface UsageLimitPair {
  soft: number;
  hard: number;
  softLanes?: number;
}

/** The usage limits the decider uses now: the user's, once set in the UI, else the defaults (HOPPER_SOFT_LIMIT / HOPPER_HARD_LIMIT, 1 soft lane). */
export interface UsageLimits extends UsageLimitPair {
  softLanes: number;
  defaults: Required<UsageLimitPair>;
  /** True once the user set them: they win over the defaults from then on. */
  set: boolean;
}

/** `GET /api/usage`: every reading, every usage source's state, the limits, and the lane effect per machine. */
export interface UsageReport {
  readings: UsageReading[];
  sources: UsageSourceReport[];
  limits: UsageLimits;
  machines: MachineLaneEffect[];
}

// Tool accounts (issue #1128, design.md "Tool accounts"): the account each machine's agent tool is signed in as, one entry per
// service and identity, gathered from the usage sources' accounts.

/** What a machine's tool says of its sign-in: signed in as the account, signed in as nobody, or not known (no read, a read failed). */
export type ToolLogin = 'signed-in' | 'signed-out' | 'unknown';

/** One machine that uses a tool account: what its usage source last read there. */
export interface ToolAccountMachine {
  machineId: string;
  /** The machine's label; its id when it is not configured now. */
  label: string;
  /** The usage source that reads the tool there. */
  source: string;
  login: ToolLogin;
  /** Why the login is not known, or why the source has no readings now. */
  problem?: string;
  /** When the source last read the account there. */
  readAt?: string;
  /** When a job of the source's executors last started there. */
  lastUsedAt?: string;
  /** Its source can start the tool's sign-in there (issue #1128): `POST /ui/api/tool-accounts/sign-in`. */
  signIn?: true;
  /** The infra credentials the machine's job user holds (issues #1128 part 7, #1248): a machine holding any is not ready. Absent: none, or not read. */
  infraCredentials?: string[];
  /** Not signed in (issue #1269): who the machine's tool was last signed in as, `null` when none is known; absent when not read. */
  lastAccount?: LastAccount | null;
  /** Signed in: when the tool says its sign-in there ends (issue #1211); absent when the tool gives no time. */
  expiresAt?: string;
}

/** One tool account: a service and the identity its machines are signed in as. No identity: the machines signed in as nobody. */
export interface ToolAccount {
  service: string;
  identity?: string;
  /** Plain facts the tool gave: plan, organization, sign-in method. */
  detail: Record<string, string | string[]>;
  /** signed-in when any machine is; signed-out when every machine read is; else unknown. */
  login: ToolLogin;
  machines: ToolAccountMachine[];
  /** The latest `lastUsedAt` of its machines. */
  lastUsedAt?: string;
  /** Its week windows (spend): the newest reading of each window over its machines, throttling ones first. */
  spend: UsageReading[];
}

/** `GET /api/tool-accounts`. */
export interface ToolAccountsReport { accounts: ToolAccount[] }

/**
 * A tool's sign-in a usage source started on its machine (issue #1128, design.md "Tool sign-in"): the sign-in URL a person opens,
 * and where the code the sign-in page then shows goes. The tool keeps its own token; this carries none.
 */
export interface ToolSignIn {
  /** The machine it runs on. */
  machineId: string;
  /** The tool: `claude`. */
  tool: string;
  url: string;
  /** Give the tool the code; resolves when it ended: signed in, or why not. Once only. */
  paste(code: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Stop it. */
  cancel(): void;
}

/** What can start a tool's sign-in (issue #1128): a usage source, on the machine it reads. */
export interface ToolSignInStart {
  /**
   * The machine and tool `signIn` would sign in, before it runs anything (issue #2898): a client's new sign-in stops the one it
   * holds, so one that waits there must be found first. Rejects with why it cannot start. Absent: known only once it started.
   */
  signInTarget?(): Promise<{ machineId: string; tool: string }>;
  /** Start its tool's sign-in on its machine; `email`: the account to pre-fill. Rejects with why it cannot start. Absent: it cannot. */
  signIn?(o: { email?: string }): Promise<ToolSignIn>;
}
