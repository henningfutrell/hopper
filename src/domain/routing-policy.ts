// Routing policy (issue #3020, design.md "Routing policy"): layered rules in the database that decide which executor,
// model, effort and speed a job is started with. Layers, widest first: **org** (the hopper's admins, the instance's
// record), **project** (an admin's rule for a repository, in the same record), **user** (the user's own record) and
// **job** (its labels, and a direct job's own `routingPolicy` through the API, part 6). Two kinds of rule. A **guardrail** denies or caps; the org layer is the ceiling and a lower layer
// may only narrow it, but an admin's **policy override**, with a reason and an expiry, widens it for one user or one
// repository. A **preference** picks; the most specific layer wins. In one layer the first matching rule wins. A
// guardrail that leaves no allowed model refuses the job's start with its reason. The hopper runs local executors and
// never calls a model API for them: the policy only chooses what a job starts with, and records why. Pure.
import { z } from 'zod';
import { glob } from './glob.ts';
import type { ModelChoice } from './model-routing.ts';
import { spendCapsOf, spendCapWhy, type PeriodCaps, type SpendCap } from './routing-budgets.ts';
import { STAGE_KNOBS, stageKnobs, type StageKnobs } from './routing-stage.ts';
import { MAX_USAGE_EVENT_RETENTION_DAYS } from './usage-events.ts';
import { SHADOW_SAMPLE_DEFAULT, STRATEGIES, STRATEGY_NAMES, shadowSampled, type EarlierChoice, type ModelSide, type StrategyName, type StrategyPoint, type StrategyState } from './routing-strategies.ts';

export const POLICY_LAYERS = ['org', 'project', 'user', 'job'] as const;
export type PolicyLayer = typeof POLICY_LAYERS[number];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = typeof EFFORTS[number];
export const SPEEDS = ['standard', 'fast'] as const;
export type Speed = typeof SPEEDS[number];
/** Fast mode as a guardrail: `standard` serves a fast ask at standard speed, `block` refuses it; absent: allowed. */
export const FAST_MODES = ['standard', 'block'] as const;
export type FastMode = typeof FAST_MODES[number];

/** Deny or cap. Each field left out says nothing; a lower layer can only make each one narrower. */
export interface Guardrails extends PeriodCaps {
  /** The executor instances (executors) a job may start on. */
  executors?: string[];
  /** The models a job may run on, as globs (`*` any run of characters; `*` alone also allows the agent's own default). */
  models?: string[];
  /** Off: a job on the frontier model runs on the efficient model. */
  frontier?: boolean;
  fastMode?: FastMode;
  /** The highest effort per model (a glob; `*` for every model). */
  maxEffort?: Record<string, Effort>;
  /** A job's caps; 0 or absent: none from this rule. The day and month caps (part 5, `PeriodCaps`) count the user's jobs, or a project rule's repositories'. */
  jobTokens?: number; jobCostUsd?: number;
  /** Off: the rogue prompt rules of the usage alerts (issue #3023) do not look at the job's model calls (part 8). */
  promptRules?: boolean;
  /** Off: no content check may read the text of the job's prompts (part 8). The content checks themselves are opt-in, issue #3023. */
  contentChecks?: boolean;
  /** The most days the job's usage events are kept (part 8); the lower of it and the usage event settings' retention holds. */
  usageRetentionDays?: number;
}

/** What the usage checks may do with a job's model calls (part 8), as its decision keeps it. */
export interface UsageGuard { promptRules: boolean; contentChecks: boolean; retentionDays?: number }

/** Pick. The most specific layer wins, field by field. */
export interface Preferences {
  /** The frontier model (the strong model choice's) and the efficient model (the cheap one's), over model routing's. */
  frontier?: string; efficient?: string;
  /** The order to try models in when the job's model is not allowed. */
  models?: string[];
  effort?: Effort; speed?: Speed;
  /** The strategy that picks the job's model (part 3, `src/domain/routing-strategies.ts`); absent: `tiered`, as model routing chose. */
  strategy?: StrategyName;
  /** A shadow run: another strategy's choice, computed and recorded for `sample` of the jobs (default 0.1), never applied. */
  shadow?: { strategy: StrategyName; sample?: number };
  /** The `stage` strategy's knobs (part 4, `src/domain/routing-stage.ts`); each left out takes its default. */
  stage?: Partial<StageKnobs>;
}

export interface PolicyRule {
  name: string;
  /** org or project in the instance's record; user in a user's. A project rule names its repository. */
  layer: Exclude<PolicyLayer, 'job'>;
  /** Off: kept, but it matches nothing. */
  on: boolean;
  match: { repo?: string; label?: string };
  guard?: Guardrails; prefer?: Preferences;
}

/** A job's own guardrails (part 6): no day or month cap, which counts a user's or a project's jobs, not one job's. */
export type JobGuardrails = Omit<Guardrails, keyof PeriodCaps>;

/**
 * The job layer through the API (part 6): a direct job's own rule, as its submitter (a person, an agent, an API token) gave
 * it. Its guardrails only narrow, as every lower layer's; its preferences win over every other layer, the labels' too.
 */
export interface JobPolicy { guard?: JobGuardrails; prefer?: Preferences }

/** An admin's widening of the org layer's guardrails for one user or one repository, until it expires. */
export interface PolicyOverride { name: string; user?: string; repo?: string; widen: Guardrails; reason: string; expires: string; by: string; at: string }

/** One saved version of a record, kept for rollback. */
export interface PolicyVersion { version: number; at: string; by: string; rules: PolicyRule[]; overrides: PolicyOverride[] }

/** A layer record as stored: the instance's (org and project rules, overrides) or a user's (user rules). */
export interface RoutingPolicyRecord { version: number; rules: PolicyRule[]; overrides: PolicyOverride[]; history: PolicyVersion[] }

/** A rule that fired, or an override that applied (`kind: override`, rule: its name). */
export interface FiredRule { layer: PolicyLayer; rule: string; kind: 'guardrail' | 'preference' | 'override' }

interface ModelAllow { layer: PolicyLayer; rule: string; allow: string[] }
/** The guardrails that hold for a job, each scalar with the rule that set it. */
export interface EffectiveGuard {
  executors?: string[]; models: ModelAllow[]; frontier: boolean; fastMode?: FastMode; maxEffort: Record<string, Effort>; jobTokens: number; jobCostUsd: number;
  /** Every day and month cap of every layer (part 5): each holds, so a lower layer only narrows. */
  spend: SpendCap[];
  /** Part 8: the usage guardrails; `usageRetentionDays` 0 is none from the policy. */
  promptRules: boolean; contentChecks: boolean; usageRetentionDays: number;
  from: Partial<Record<'executors' | 'frontier' | 'fastMode' | 'maxEffort' | 'jobTokens' | 'jobCostUsd' | 'promptRules' | 'contentChecks' | 'usageRetentionDays', string>>;
}
export interface EffectivePolicy {
  guard: EffectiveGuard; prefer: Preferences; preferFrom: Partial<Record<keyof Preferences, string>>;
  fired: FiredRule[]; versions: { org: number; user: number };
}

/** The work as the policy matches it; `job`: the job layer's own rule (a direct job's, part 6). */
export interface PolicyWork { repo?: string; labels: readonly string[]; job?: JobPolicy }

export const HISTORY_KEPT = 50;
export const EMPTY_POLICY: RoutingPolicyRecord = { version: 0, rules: [], overrides: [], history: [] };
const EFFORT_LABEL = /^hopper:effort-(low|medium|high|xhigh|max)$/i, SPEED_LABEL = /^hopper:speed-(standard|fast)$/i;
const lower = (s: string) => s.toLowerCase();
const who = (layer: PolicyLayer, rule: string) => `${layer}/${rule}`;
/** The job layer's rule through the API, as a decision names it. */
export const JOB_API_RULE = 'api';

function matches(r: PolicyRule, w: PolicyWork): boolean {
  if (!r.on) return false;
  if (r.match.repo !== undefined && (w.repo === undefined || !glob(r.match.repo, w.repo))) return false;
  return r.match.label === undefined || w.labels.some((l) => lower(l) === lower(r.match.label!));
}

/** Whether an override applies now to this user or repository. */
export const overrideApplies = (o: PolicyOverride, userId: string, w: PolicyWork, now: Date): boolean =>
  Date.parse(o.expires) > now.getTime() && (o.user === undefined || o.user === userId) && (o.repo === undefined || (w.repo !== undefined && glob(o.repo, w.repo)));

const EFFORT_RANK = (e: Effort) => EFFORTS.indexOf(e);
const lowest = (a: number, b: number | undefined) => (b !== undefined && b > 0 && (a === 0 || b < a) ? b : a);

function narrow(g: EffectiveGuard, by: Guardrails, layer: PolicyLayer, rule: string, repo: string | undefined): void {
  const at = who(layer, rule);
  if (by.executors) { g.executors = g.executors ? g.executors.filter((h) => by.executors!.includes(h)) : [...by.executors]; g.from.executors = at; }
  if (by.models) g.models.push({ layer, rule, allow: [...by.models] });
  if (by.frontier === false && g.frontier) { g.frontier = false; g.from.frontier = at; }
  if (by.fastMode && (g.fastMode === undefined || (g.fastMode === 'standard' && by.fastMode === 'block'))) { g.fastMode = by.fastMode; g.from.fastMode = at; }
  for (const [m, e] of Object.entries(by.maxEffort ?? {})) {
    const was = g.maxEffort[m];
    if (was === undefined || EFFORT_RANK(e) < EFFORT_RANK(was)) { g.maxEffort[m] = e; g.from.maxEffort = at; }
  }
  const t = lowest(g.jobTokens, by.jobTokens), c = lowest(g.jobCostUsd, by.jobCostUsd);
  if (t !== g.jobTokens) { g.jobTokens = t; g.from.jobTokens = at; }
  if (c !== g.jobCostUsd) { g.jobCostUsd = c; g.from.jobCostUsd = at; }
  if (by.promptRules === false && g.promptRules) { g.promptRules = false; g.from.promptRules = at; }
  if (by.contentChecks === false && g.contentChecks) { g.contentChecks = false; g.from.contentChecks = at; }
  const r = lowest(g.usageRetentionDays, by.usageRetentionDays);
  if (r !== g.usageRetentionDays) { g.usageRetentionDays = r; g.from.usageRetentionDays = at; }
  if (layer !== 'job') g.spend.push(...spendCapsOf(by, layer, rule, repo));
}

/**
 * The policy that holds for a job of this user on this work, now: each layer's first matching rule with guardrails
 * narrows, from the org layer (widened by the overrides that apply) down; each layer's first matching rule with
 * preferences sets them, the most specific layer last. The job layer is the work's labels (`hopper:effort-<effort>`,
 * `hopper:speed-<speed>`), then its own rule through the API (`work.job`, part 6), which narrows last and picks last.
 */
export function effectivePolicy(o: { org?: RoutingPolicyRecord; user?: RoutingPolicyRecord; userId: string; work: PolicyWork; now: Date }): EffectivePolicy {
  const org = o.org ?? EMPTY_POLICY, user = o.user ?? EMPTY_POLICY;
  const guard: EffectiveGuard = { models: [], frontier: true, maxEffort: {}, jobTokens: 0, jobCostUsd: 0, spend: [], promptRules: true, contentChecks: true, usageRetentionDays: 0, from: {} };
  const prefer: Preferences = {}, preferFrom: EffectivePolicy['preferFrom'] = {}, fired: FiredRule[] = [];
  const rules = [...org.rules.filter((r) => r.layer === 'org'), ...org.rules.filter((r) => r.layer === 'project'), ...user.rules.filter((r) => r.layer === 'user')];
  const overrides = org.overrides.filter((x) => overrideApplies(x, o.userId, o.work, o.now));
  for (const layer of ['org', 'project', 'user'] as const) {
    const here = rules.filter((r) => r.layer === layer && matches(r, o.work));
    const g = here.find((r) => r.guard !== undefined);
    if (g) {
      const widened = layer === 'org' ? overrides.reduce<Guardrails>((acc, x) => ({ ...acc, ...x.widen }), g.guard!) : g.guard!;
      narrow(guard, widened, layer, g.name, g.match.repo); fired.push({ layer, rule: g.name, kind: 'guardrail' });
    }
    const p = here.find((r) => r.prefer !== undefined);
    if (p) {
      for (const [k, v] of Object.entries(p.prefer!) as [keyof Preferences, never][]) { if (v !== undefined) { prefer[k] = v; preferFrom[k] = who(layer, p.name); } }
      fired.push({ layer, rule: p.name, kind: 'preference' });
    }
  }
  for (const x of overrides) fired.push({ layer: 'org', rule: x.name, kind: 'override' });
  for (const l of o.work.labels) {
    const e = EFFORT_LABEL.exec(l)?.[1], s = SPEED_LABEL.exec(l)?.[1];
    if (e) { prefer.effort = lower(e) as Effort; preferFrom.effort = who('job', lower(l)); fired.push({ layer: 'job', rule: lower(l), kind: 'preference' }); }
    if (s) { prefer.speed = lower(s) as Speed; preferFrom.speed = who('job', lower(l)); fired.push({ layer: 'job', rule: lower(l), kind: 'preference' }); }
  }
  const job = o.work.job;
  if (job?.guard) { narrow(guard, job.guard, 'job', JOB_API_RULE, o.work.repo); fired.push({ layer: 'job', rule: JOB_API_RULE, kind: 'guardrail' }); }
  if (job?.prefer) {
    for (const [k, v] of Object.entries(job.prefer) as [keyof Preferences, never][]) { if (v !== undefined) { prefer[k] = v; preferFrom[k] = who('job', JOB_API_RULE); } }
    fired.push({ layer: 'job', rule: JOB_API_RULE, kind: 'preference' });
  }
  return { guard, prefer, preferFrom, fired, versions: { org: org.version, user: user.version } };
}

/** Whether every layer's model list allows the model ('' : the agent's own default, allowed only by a `*`). */
export const modelAllowed = (g: EffectiveGuard, model: string): boolean => g.models.every((m) => m.allow.some((p) => glob(p, model)));

/** One choice the job's agent cannot take at its start yet: kept on the job as advisory, with why. */
export interface AdvisoryChoice<T> { value: T; applied: boolean; why: string }

/** What the policy decided for a job, kept on its spec (`spec.routingPolicy`). */
export interface PolicyDecision {
  /** The model the job starts on ('' : the agent's own default). */
  model: string;
  /** The efficient and frontier models the choice was made between (part 7: the savings price a job at its frontier model). Absent: a job from before it. */
  models?: Record<ModelSide, string>;
  effort?: AdvisoryChoice<Effort>; speed?: AdvisoryChoice<Speed>;
  /** The guardrails' job caps; 0: none from the policy. */
  budget: { jobTokens: number; jobCostUsd: number };
  /** The day and month caps that held at intake (part 5); admission reads the current policy's. Absent: none. */
  spend?: SpendCap[];
  why: string[]; fired: FiredRule[]; versions: { org: number; user: number };
  /** The strategy a preference named (part 3): its side, where it is applied and whether it was, and why. Absent: `tiered`, none named. */
  strategy?: {
    name: StrategyName; side?: ModelSide; escalated?: true; needs: StrategyPoint[]; applied: boolean; why: string;
    /** A strategy that chooses at each turn (part 4): whether this job takes a choice at each turn, or advisory only, and why. */
    turn?: { applied: boolean; why: string };
    /** `stage`'s knobs with their defaults, and its two models within the guardrails: what each turn's choice reads. */
    stage?: StageKnobs & { models: Record<ModelSide, string> };
  };
  /**
   * A sampled shadow run: the model another strategy would have started the job on, within the guardrails, and whether it is
   * the one that ran. A `stage` shadow of a job that runs another strategy (part 9) also keeps `turn` and `stage`: its choice
   * at each turn is recorded (`job.turn_routed` with `shadow`) where the executor starts each turn, and never applied.
   */
  shadow?: { strategy: StrategyName; model: string; side?: ModelSide; same: boolean; refused?: true; why: string } & Partial<Pick<NonNullable<PolicyDecision['strategy']>, 'turn' | 'stage'>>;
  /** The usage guardrails that held at intake (part 8). Absent: none set, so every usage check may run and the settings' retention holds. */
  usage?: UsageGuard;
}

/** What the usage checks may do with a job's model calls, from its decision (part 8); with none, all of it. */
export const usageGuardOf = (d: Pick<PolicyDecision, 'usage'> | undefined): UsageGuard =>
  ({ promptRules: d?.usage?.promptRules ?? true, contentChecks: d?.usage?.contentChecks ?? true, ...(d?.usage?.retentionDays ? { retentionDays: d.usage.retentionDays } : {}) });
export type PolicyOutcome = { ok: true; decision: PolicyDecision } | { ok: false; refused: string; fired: FiredRule[] };

/** What a job would start with before the policy: its executor, its model, its model choice (from model routing) and model routing's two models. */
export interface PolicyAsk {
  executor: string; model: string; choice?: ModelChoice; models: { efficient: string; frontier: string };
  /** The item's own model, when its source names one (part 3: it wins over every strategy). */
  itemModel?: string;
  /** Model routing escalated the item: the earlier job whose failure did. */
  escalatedBy?: string;
  /** The item's job before this one, as a strategy reads it. */
  earlier?: EarlierChoice;
  /** The key a shadow run is sampled by; absent (a dry run): sampled while its rate is above 0. */
  sample?: string;
  /** Where the job's executor takes a model choice (part 4): `turn` for a print-mode executor, which starts every turn. Absent: a dry run. */
  points?: readonly StrategyPoint[];
}

const NOT_AT_START = 'advisory only: the agent is started with no such setting yet';
const named = (m: string) => (m === '' ? "the agent's default model" : `model ${m}`);

type Guarded = { ok: true; model: string; why: string[] } | { ok: false; refused: string };

/**
 * The model kept within the guardrails: a frontier model moves to the efficient one while frontier models are off; a model
 * not allowed moves to the first allowed of the preferred order, the efficient model and the frontier model; none: refused.
 */
function guarded(g: EffectiveGuard, prefer: Preferences, models: Record<ModelSide, string>, start: string): Guarded {
  const why: string[] = [];
  const blocked = (m: string) => !g.frontier && m === models.frontier;
  let model = start;
  if (blocked(model)) { model = models.efficient; why.push(`Guardrail ${g.from.frontier}: frontier models are off, so ${named(model)}, the efficient one.`); }
  if (modelAllowed(g, model) && !blocked(model)) return { ok: true, model, why };
  const tries = [...new Set([...(prefer.models ?? []), models.efficient, models.frontier])].filter((m) => !blocked(m));
  const next = tries.find((m) => modelAllowed(g, m));
  const lists = g.models.map((m) => `${who(m.layer, m.rule)} allows ${m.allow.join(', ')}`).join('; ');
  if (next === undefined) return { ok: false, refused: `Routing policy allows no model for this job: ${lists}. Tried ${[model, ...tries].map(named).join(', ')}.` };
  return { ok: true, model: next, why: [...why, `Guardrails: ${named(model)} is not allowed (${lists}), so ${named(next)}.`] };
}

/** A per-turn strategy's record (part 4): applied where the executor starts each turn, else advisory only; its knobs and its two models within the guardrails. */
function perTurn(g: EffectiveGuard, prefer: Preferences, models: Record<ModelSide, string>, model: string, ask: PolicyAsk, shadow = false): Pick<NonNullable<PolicyDecision['strategy']>, 'turn' | 'stage'> {
  const held = (m: string) => { const k = guarded(g, prefer, models, m); return k.ok ? k.model : model; };
  const applied = ask.points?.includes('turn') === true;
  const why = applied ? `executor ${ask.executor} starts each turn, so the model ${shadow ? 'the shadow run would choose is recorded before each one, and not applied' : 'is chosen again before each one'}.`
    : ask.points ? `advisory only: executor ${ask.executor} takes a model only at a job's start (an interactive pane), and no pass-through proxy is on.` : 'advisory only: a dry run starts no turn.';
  return { turn: { applied, why }, stage: { ...stageKnobs(prefer.stage), models: { efficient: held(models.efficient), frontier: held(models.frontier) } } };
}

/** The policy's choice for one job, or its refusal. Undefined: no rule fired, so nothing changes (as before issue #3020). */
export function policyChoice(p: EffectivePolicy, ask: PolicyAsk): PolicyOutcome | undefined {
  if (p.fired.length === 0) return undefined;
  const { guard: g, prefer, preferFrom } = p;
  if (g.executors && !g.executors.includes(ask.executor)) {
    return { ok: false, refused: `Routing policy refuses executor ${ask.executor}: guardrail ${g.from.executors} allows ${g.executors.length ? g.executors.join(', ') : 'no executor'}.`, fired: p.fired };
  }
  const why: string[] = [];
  const models = { efficient: prefer.efficient ?? ask.models.efficient, frontier: prefer.frontier ?? ask.models.frontier };
  const state: StrategyState = {
    asked: ask.model, models, ...(ask.itemModel ? { itemModel: ask.itemModel } : {}), ...(ask.choice ? { choice: ask.choice } : {}),
    ...(ask.escalatedBy ? { escalatedBy: ask.escalatedBy } : {}), ...(ask.earlier ? { earlier: ask.earlier } : {}),
  };
  const pick = STRATEGIES[prefer.strategy ?? 'tiered'].choose(state);
  if (prefer.strategy) why.push(`Strategy ${prefer.strategy} (${preferFrom.strategy}): ${pick.why}`);
  else if (pick.side && prefer[pick.side] !== undefined && pick.model !== ask.model) why.push(`Preference ${preferFrom[pick.side]}: the ${pick.side} model is ${named(pick.model)}.`);
  const kept = guarded(g, prefer, models, pick.model);
  if (!kept.ok) return { ok: false, refused: kept.refused, fired: p.fired };
  why.push(...kept.why);
  const model = kept.model;
  const decision: PolicyDecision = { model, models, budget: { jobTokens: g.jobTokens, jobCostUsd: g.jobCostUsd }, why, fired: p.fired, versions: p.versions };
  if (prefer.strategy) {
    const s = STRATEGIES[prefer.strategy];
    decision.strategy = { name: s.name, ...(pick.side ? { side: pick.side } : {}), ...(pick.escalated ? { escalated: true } : {}), needs: [...s.needs], applied: s.needs.includes('start'), why: pick.why };
    if (s.needs.includes('turn')) Object.assign(decision.strategy, perTurn(g, prefer, models, model, ask));
  }
  const shadow = prefer.shadow;
  if (shadow && shadowSampled(ask.sample, shadow.sample ?? SHADOW_SAMPLE_DEFAULT)) {
    const other = STRATEGIES[shadow.strategy].choose(state), held = guarded(g, prefer, models, other.model);
    const would = held.ok ? held.model : other.model;
    decision.shadow = { strategy: shadow.strategy, model: would, ...(other.side ? { side: other.side } : {}), same: held.ok && would === model, ...(held.ok ? {} : { refused: true as const }),
      why: held.ok ? [other.why, ...held.why].join(' ') : `${other.why} The guardrails refuse it: ${held.refused}` };
    if (held.ok && prefer.strategy !== shadow.strategy && STRATEGIES[shadow.strategy].needs.includes('turn')) Object.assign(decision.shadow, perTurn(g, prefer, models, model, ask, true));
  }
  if (prefer.effort) {
    const cap = Object.entries(g.maxEffort).filter(([m]) => glob(m, model)).map(([, e]) => e).sort((a, b) => EFFORT_RANK(a) - EFFORT_RANK(b))[0];
    const value = cap !== undefined && EFFORT_RANK(cap) < EFFORT_RANK(prefer.effort) ? cap : prefer.effort;
    decision.effort = { value, applied: false, why: `${value === prefer.effort ? `Preference ${preferFrom.effort}` : `Guardrail ${g.from.maxEffort} caps ${prefer.effort} at ${value}`}; ${NOT_AT_START}.` };
  }
  if (prefer.speed === 'fast' && g.fastMode === 'block') return { ok: false, refused: `Routing policy blocks fast mode (guardrail ${g.from.fastMode}), and preference ${preferFrom.speed} asks for it.`, fired: p.fired };
  if (prefer.speed) {
    const value: Speed = prefer.speed === 'fast' && g.fastMode === 'standard' ? 'standard' : prefer.speed;
    decision.speed = { value, applied: false, why: `${value === prefer.speed ? `Preference ${preferFrom.speed}` : `Guardrail ${g.from.fastMode} serves fast mode at standard speed`}; ${NOT_AT_START}.` };
  }
  if (g.spend.length > 0) { decision.spend = g.spend; why.push(...g.spend.map(spendCapWhy)); }
  if (!g.promptRules || !g.contentChecks || g.usageRetentionDays > 0) {
    decision.usage = { promptRules: g.promptRules, contentChecks: g.contentChecks, ...(g.usageRetentionDays > 0 ? { retentionDays: g.usageRetentionDays } : {}) };
    if (!g.promptRules) why.push(`Guardrail ${g.from.promptRules}: the rogue prompt rules are off for this job.`);
    if (!g.contentChecks) why.push(`Guardrail ${g.from.contentChecks}: no content check may read this job's prompts.`);
    if (g.usageRetentionDays > 0) why.push(`Guardrail ${g.from.usageRetentionDays} keeps this job's usage events at most ${g.usageRetentionDays} days.`);
  }
  if (g.jobTokens > 0 || g.jobCostUsd > 0) why.push(`Guardrail caps the job at ${[g.jobTokens > 0 ? `${g.jobTokens} tokens (${g.from.jobTokens})` : '', g.jobCostUsd > 0 ? `$${g.jobCostUsd} (${g.from.jobCostUsd})` : ''].filter(Boolean).join(' and ')}.`);
  return { ok: true, decision };
}

/** The record with its rules and overrides saved as a new version, kept in its history. */
export function savedPolicy(was: RoutingPolicyRecord | undefined, next: { rules: PolicyRule[]; overrides: PolicyOverride[] }, at: string, by: string): RoutingPolicyRecord {
  const prev = was ?? EMPTY_POLICY, version = prev.version + 1;
  return { version, rules: next.rules, overrides: next.overrides, history: [...prev.history, { version, at, by, rules: next.rules, overrides: next.overrides }].slice(-HISTORY_KEPT) };
}

/** The record rolled back to an earlier version, as a new version; undefined: that version is not kept. */
export function rolledBack(was: RoutingPolicyRecord | undefined, version: number, at: string, by: string): RoutingPolicyRecord | undefined {
  const v = was?.history.find((h) => h.version === version);
  return v ? savedPolicy(was, { rules: v.rules, overrides: v.overrides }, at, by) : undefined;
}

/** The overrides that have not expired. */
export const liveOverrides = (r: RoutingPolicyRecord, now: Date): PolicyOverride[] => r.overrides.filter((o) => Date.parse(o.expires) > now.getTime());

const text = z.string().trim().min(1).max(200);
const model = z.string().regex(/^$|^[A-Za-z0-9*][A-Za-z0-9._:*[\]-]{0,99}$/, 'a model alias, id or glob');
const tokens = z.number().int().min(0).max(1e12).optional(), usd = z.number().min(0).max(1e6).optional();
const caps = { jobTokens: tokens, jobCostUsd: usd, dayTokens: tokens, dayCostUsd: usd, monthTokens: tokens, monthCostUsd: usd };
export const GUARDRAILS = z.strictObject({
  executors: z.array(text).max(50).optional(), models: z.array(model).max(100).optional(), frontier: z.boolean().optional(),
  fastMode: z.enum(FAST_MODES).optional(), maxEffort: z.record(model, z.enum(EFFORTS)).optional(), ...caps,
  promptRules: z.boolean().optional(), contentChecks: z.boolean().optional(), usageRetentionDays: z.number().int().min(1).max(MAX_USAGE_EVENT_RETENTION_DAYS).optional(),
});
export const PREFERENCES = z.strictObject({ frontier: model.optional(), efficient: model.optional(), models: z.array(model).max(100).optional(), effort: z.enum(EFFORTS).optional(), speed: z.enum(SPEEDS).optional(),
  strategy: z.enum(STRATEGY_NAMES).optional(), shadow: z.strictObject({ strategy: z.enum(STRATEGY_NAMES), sample: z.number().min(0).max(1).optional() }).optional(), stage: STAGE_KNOBS.optional() });
const rule = z.strictObject({
  name: text, layer: z.enum(['org', 'project', 'user']), on: z.boolean().default(true),
  match: z.strictObject({ repo: text.optional(), label: text.optional() }).default({}), guard: GUARDRAILS.optional(), prefer: PREFERENCES.optional(),
}).refine((r) => r.guard !== undefined || r.prefer !== undefined, 'a rule sets guard, prefer or both')
  .refine((r) => r.layer !== 'project' || r.match.repo !== undefined, 'a project rule names its repository (match.repo)');
const unique = (rules: { name: string }[], ctx: z.RefinementCtx) => {
  const seen = new Set<string>();
  for (const r of rules) { if (seen.has(r.name)) ctx.addIssue({ code: 'custom', message: `rule ${r.name} named twice; a job records the rule by name` }); seen.add(r.name); }
};
/** A job's own rule through the API (part 6): guardrails with no day or month cap, preferences, or both. */
export const JOB_POLICY = z.strictObject({ guard: GUARDRAILS.omit({ dayTokens: true, dayCostUsd: true, monthTokens: true, monthCostUsd: true }).optional(), prefer: PREFERENCES.optional() })
  .refine((r) => r.guard !== undefined || r.prefer !== undefined, 'a job\'s routing policy sets guard, prefer or both');
/** The rules of the instance's record (org and project layers), as an admin saves them. */
export const ORG_RULES = z.array(rule).max(200).superRefine(unique).refine((rs) => rs.every((r) => r.layer !== 'user'), 'the hopper\'s rules are of the org or project layer');
/** The rules of a user's record. */
export const USER_RULES = z.array(rule).max(200).superRefine(unique).refine((rs) => rs.every((r) => r.layer === 'user'), 'a user\'s rules are of the user layer');
/** An override as an admin grants it; the hopper adds who and when. */
export const OVERRIDE_BODY = z.strictObject({ name: text, user: text.optional(), repo: text.optional(), widen: GUARDRAILS, reason: text, expires: z.iso.datetime() })
  .refine((o) => (o.user === undefined) !== (o.repo === undefined), 'an override names a user or a repository, not both');

/** GET /api/routing-policy/dry-run: the policy that holds, what model routing would choose, and the policy's outcome. */
export interface PolicyDryRun { effective: EffectivePolicy; modelRoute?: import('./model-routing.ts').ModelRoute; outcome?: PolicyOutcome }
