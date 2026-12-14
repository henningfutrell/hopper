// Agent routes (issue #3329, design.md "Agent routes"): one central map of which agent answers each supporting call. The key
// is a caller (an agent-call record's caller: `fencing`, `triage`, `tldr`, `plugin:<id>`, …) and a tier (`cheap`, `strong`);
// the value, the agent: harness, provider, model and effort, and a fallback the call takes when that agent is unavailable.
// The recorded agent-call API (src/agent-calls/) resolves the agent from it: a caller names only its caller and tier. Kept in
// `agent_routes`, seeded with the shipped defaults, which match what each caller ran before the map; an admin edits it in
// Settings → Agent routes. The map stays inside the routing policy's guardrails (issue #3020): an agent they do not allow is
// unavailable, and the call takes its fallback. Local, signed-in harnesses only: no API key, no `.env`. Pure.
import { z } from 'zod';
import { glob } from './glob.ts';
import type { ModelRoutingSettings } from './model-routing.ts';
import { EFFORTS, modelAllowed, type Effort, type EffectiveGuard, type JobPolicy } from './routing-policy.ts';

/** The tiers a caller names: the cheap agent for a summary or a check, the strong one for a judgment. */
export const AGENT_ROUTE_TIERS = ['cheap', 'strong'] as const;
export type AgentRouteTier = (typeof AGENT_ROUTE_TIERS)[number];

/** The harnesses a routed call runs on: the local, signed-in `claude` CLI in print mode (src/plugins/claude-print.ts). */
export const AGENT_ROUTE_HARNESSES = ['claude-code'] as const;
/** The providers of those harnesses. */
export const AGENT_ROUTE_PROVIDERS = ['anthropic'] as const;

/**
 * The agent a route names. `model` absent: the model the caller itself names (a setting of its own, or a plugin's ask), else
 * the tier's model (`TIER_MODELS`). `effort` absent: the harness's own.
 */
export interface AgentChoice { harness: string; provider: string; model?: string; effort?: Effort }

/** One entry of the map. `edited`: when and by whom an admin last changed it; absent, the shipped default. */
export interface AgentRoute { caller: string; tier: AgentRouteTier; agent: AgentChoice; fallback?: AgentChoice; edited?: { at: string; by: string } }

/**
 * A caller of the map: its name, the tiers it names, and what it is, for Settings. `open` (issue #3329 part 3): when neither
 * the route nor the caller names a model, the model stays open — the job's routing picks it (a watcher run, a conductor
 * turn) —, never the tier's.
 */
export interface AgentRouteCaller { caller: string; tiers: readonly AgentRouteTier[]; what: string; open?: boolean }

/** The callers that resolve their agent through the map. `plugin:*`: every plugin with no entry of its own. */
export const AGENT_ROUTE_CALLERS: readonly AgentRouteCaller[] = [
  { caller: 'fencing', tiers: ['cheap'], what: "Tool-less fencing of a job's prompt" },
  { caller: 'fencing:proxy-read', tiers: ['cheap'], what: 'Fencing of a read through the GitHub proxy' },
  { caller: 'fencing:comment', tiers: ['cheap'], what: 'Fencing of an issue comment' },
  { caller: 'triage', tiers: ['cheap'], what: 'Read-only triage of an item' },
  { caller: 'tldr', tiers: ['cheap'], what: "A card's TL;DR" },
  { caller: 'completion-review', tiers: ['strong'], what: 'The model review of a completion review (its model: Settings → Completion review)' },
  { caller: 'plugin:*', tiers: ['cheap', 'strong'], what: "A plugin's model call (its model: the plugin's own ask)" },
  { caller: 'questions:*', tiers: ['strong'], what: "A question escalation level's answer (its model: the level's own, Settings → Plugins)" },
  { caller: 'review:*', tiers: ['strong'], what: "A reviewer level's review of a proposal or a research report (its model: the level's own)" },
  { caller: 'room-watcher', tiers: ['strong'], what: "A waiting room watcher run, a look-only job (its model: Settings → Waiting room watcher, else the job's routing)", open: true },
  { caller: 'conductor:*', tiers: ['strong'], what: "A conductor's turn, a look-only job (its model: the conductor's own, else the job's routing)", open: true },
  { caller: 'issue-drafts', tiers: ['strong'], what: "An issue draft on the claude CLI (its model: the one picked for the draft, else opus on a machine and sonnet on the hopper's)" },
  { caller: 'job', tiers: ['cheap', 'strong'], what: "A job's agent, on an executor model routing routes (its model: model routing's cheap or strong model, else the job's routing)", open: true },
];

/** The callers named per instance (`<kind>:<name>`) that fall back to the kind's `<kind>:*` entry: plugins, the escalation levels and the conductors. */
const WILDCARD_KINDS = ['plugin', 'questions', 'review', 'conductor'] as const;
const kindOf = (caller: string): string | undefined => WILDCARD_KINDS.find((k) => caller.startsWith(`${k}:`));

/** The model of a tier when neither the route nor the caller names one. */
export const TIER_MODELS: Record<AgentRouteTier, string> = { cheap: 'haiku', strong: 'sonnet' };

const CLAUDE: AgentChoice = { harness: 'claude-code', provider: 'anthropic' };

/** The shipped defaults: what each caller ran before the map (fencing, triage and the TL;DR on Haiku; the others their own model). */
export const DEFAULT_AGENT_ROUTES: readonly AgentRoute[] = [
  ...['fencing', 'fencing:proxy-read', 'fencing:comment', 'triage', 'tldr'].map((caller): AgentRoute => ({ caller, tier: 'cheap', agent: { ...CLAUDE, model: 'haiku' } })),
  { caller: 'completion-review', tier: 'strong', agent: { ...CLAUDE } },
  { caller: 'plugin:*', tier: 'cheap', agent: { ...CLAUDE } },
  { caller: 'plugin:*', tier: 'strong', agent: { ...CLAUDE } },
  { caller: 'questions:*', tier: 'strong', agent: { ...CLAUDE } },
  { caller: 'review:*', tier: 'strong', agent: { ...CLAUDE } },
  { caller: 'room-watcher', tier: 'strong', agent: { ...CLAUDE } },
  { caller: 'conductor:*', tier: 'strong', agent: { ...CLAUDE } },
  { caller: 'issue-drafts', tier: 'strong', agent: { ...CLAUDE } },
  { caller: 'job', tier: 'cheap', agent: { ...CLAUDE } },
  { caller: 'job', tier: 'strong', agent: { ...CLAUDE } },
];

/** A caller the map takes: one of `AGENT_ROUTE_CALLERS`, one plugin's (`plugin:<id>`), one escalation level's (`questions:<level>`, `review:<level>`) or one conductor's (`conductor:<id>`). */
export const isAgentRouteCaller = (c: string): boolean => AGENT_ROUTE_CALLERS.some((x) => x.caller === c) || /^(plugin|questions|review|conductor):[A-Za-z0-9._-]{1,128}$/.test(c);

/** Whether a caller's model stays open when neither the route nor the caller names one: its own entry's, else its kind's. */
export const isOpenCaller = (caller: string): boolean => {
  const kind = kindOf(caller);
  return (AGENT_ROUTE_CALLERS.find((x) => x.caller === caller) ?? (kind ? AGENT_ROUTE_CALLERS.find((x) => x.caller === `${kind}:*`) : undefined))?.open === true;
};

/** The tiers a caller names: its own, else its kind's (`plugin:*`, `questions:*`, `review:*`). */
export const tiersOf = (caller: string): readonly AgentRouteTier[] => {
  const kind = kindOf(caller);
  return AGENT_ROUTE_CALLERS.find((x) => x.caller === caller)?.tiers ?? (kind ? AGENT_ROUTE_CALLERS.find((x) => x.caller === `${kind}:*`)?.tiers ?? [] : []);
};

const MODEL = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:[\]/-]{0,127}$/, 'a model name');
export const AGENT_CHOICE = z.strictObject({
  harness: z.enum(AGENT_ROUTE_HARNESSES), provider: z.enum(AGENT_ROUTE_PROVIDERS), model: MODEL.optional(), effort: z.enum(EFFORTS).optional(),
});

/**
 * Which entry picked a call's agent, kept on its agent-call record. `entry`: the caller of the entry that matched (`plugin:*`
 * for a plugin with none of its own, `questions:*` for a level); `source`: `edited` (an admin's entry), `default` (a shipped default as kept) or `shipped`
 * (a shipped default the map did not hold); `fallback`: the call took the entry's fallback, and why.
 */
export interface AgentRouteUse { caller: string; tier: AgentRouteTier; entry: string; source: 'edited' | 'default' | 'shipped'; fallback?: { reason: string } }

/**
 * What the map resolved for one call: the agent, its fallback, and how it was picked. `blocked`: why the agent is unavailable
 * before the call. The agent names a model but for an open caller's (`isOpenCaller`) when neither the route nor the caller does.
 */
export interface ResolvedRoute { agent: AgentChoice; fallback?: AgentChoice; use: AgentRouteUse; blocked?: string }

/** The caller's own wishes, used where the route leaves them open: its model and effort. */
export interface RouteOwn { model?: string | undefined; effort?: string | undefined }

const isEffort = (e: string | undefined): e is Effort => e !== undefined && (EFFORTS as readonly string[]).includes(e);

function filled(a: AgentChoice, tier: AgentRouteTier, own: RouteOwn, open: boolean): AgentChoice {
  const effort = a.effort ?? (isEffort(own.effort) ? own.effort : undefined);
  const model = a.model ?? (own.model || (open ? undefined : TIER_MODELS[tier]));
  return { harness: a.harness, provider: a.provider, ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

/** Why the routing policy's guardrails do not allow the agent; undefined: they allow it, or it names no model (the job's routing then picks one they allow). */
export function guardBlocks(g: EffectiveGuard | undefined, a: AgentChoice): string | undefined {
  const model = a.model;
  if (!g || !model) return undefined;
  if (!modelAllowed(g, model)) return `the routing policy does not allow model ${model}`;
  const cap = Object.entries(g.maxEffort).filter(([m]) => glob(m, model)).map(([, e]) => e).sort((x, y) => EFFORTS.indexOf(x) - EFFORTS.indexOf(y))[0];
  if (cap && a.effort && EFFORTS.indexOf(a.effort) > EFFORTS.indexOf(cap)) return `the routing policy caps the effort of ${model} at ${cap}`;
  return undefined;
}

/** The entry for a caller and tier: its own, else its kind's (`plugin:*`, `questions:*`, `review:*`); from the map, else the shipped defaults. */
function entryOf(routes: readonly AgentRoute[], caller: string, tier: AgentRouteTier): { route: AgentRoute; source: AgentRouteUse['source'] } | undefined {
  const kind = kindOf(caller);
  const keys = kind && caller !== `${kind}:*` ? [caller, `${kind}:*`] : [caller];
  for (const k of keys) {
    const kept = routes.find((r) => r.caller === k && r.tier === tier);
    if (kept) return { route: kept, source: kept.edited ? 'edited' : 'default' };
    const shipped = DEFAULT_AGENT_ROUTES.find((r) => r.caller === k && r.tier === tier);
    if (shipped) return { route: shipped, source: 'shipped' };
  }
  return undefined;
}

/**
 * The agent for a caller and tier: the entry's, its open model and effort from the caller's own (`own`), then the tier's
 * model. An agent the guardrails do not allow is `blocked`, and so is its fallback, which is left out then. Undefined: the
 * map holds no entry for the caller, and the call runs as the caller asks.
 */
export function resolveAgentRoute(routes: readonly AgentRoute[], caller: string, tier: AgentRouteTier, own: RouteOwn = {}, guard?: EffectiveGuard): ResolvedRoute | undefined {
  const e = entryOf(routes, caller, tier);
  if (!e) return undefined;
  const open = isOpenCaller(caller);
  const agent = filled(e.route.agent, tier, own, open), fallback = e.route.fallback ? filled(e.route.fallback, tier, own, open) : undefined;
  const blocked = guardBlocks(guard, agent), fallbackOk = fallback && !guardBlocks(guard, fallback) ? fallback : undefined;
  return { agent, ...(fallbackOk ? { fallback: fallbackOk } : {}), use: { caller, tier, entry: e.route.caller, source: e.source }, ...(blocked ? { blocked } : {}) };
}

/**
 * The job layer of a run's routing (a watcher run, a conductor turn, issue #3329 part 3): its routed model as both the
 * frontier and the efficient model, and its effort, over the routing's. Neither: none, the routing picks.
 */
export function runRoutingPolicy(model: string | undefined, effort: string | undefined): { routingPolicy?: JobPolicy } {
  const e = isEffort(effort) ? effort : undefined;
  if (!model && !e) return {};
  return { routingPolicy: { prefer: { ...(model ? { frontier: model, efficient: model } : {}), ...(e ? { effort: e } : {}) } } };
}

/** What a call or a job takes from its route: the agent, else its fallback when the guardrails block the agent, and why; blocked with no fallback, the agent still (the job's routing narrows it). */
export interface PickedRoute { agent: AgentChoice; use: AgentRouteUse }
const REASON_MAX = 1000;
export const pickedRoute = (r: ResolvedRoute): PickedRoute =>
  (r.blocked && r.fallback ? { agent: r.fallback, use: { ...r.use, fallback: { reason: r.blocked.slice(0, REASON_MAX) } } } : { agent: r.agent, use: r.use });

/**
 * The `job` caller (issue #3329 part 4): a job's agent at intake, on an executor model routing routes. Its tier is the job's
 * model choice: `cheap` and `strong`, model routing's two choices. Open: an entry with no model (the shipped defaults) leaves
 * model routing's model, else the job's routing picks.
 */
export const JOB_CALLER = 'job';
export const jobAgentRoutes = (routes: readonly AgentRoute[], guard?: EffectiveGuard): Record<AgentRouteTier, PickedRoute> => ({
  cheap: pickedRoute(resolveAgentRoute(routes, JOB_CALLER, 'cheap', {}, guard)!), strong: pickedRoute(resolveAgentRoute(routes, JOB_CALLER, 'strong', {}, guard)!),
});

/** Model routing's settings with each tier's routed model in place of its choice's model; a tier whose route names none keeps it. */
export function jobRoutedModels(s: ModelRoutingSettings, picks: Record<AgentRouteTier, PickedRoute>): ModelRoutingSettings {
  const c = picks.cheap.agent.model, st = picks.strong.agent.model;
  return { ...s, ...(c ? { cheap: { ...s.cheap, model: c } } : {}), ...(st ? { strong: { ...s.strong, model: st } } : {}) };
}

/** Which entry picked a job's agent, kept on its spec (`spec.agentRoute`): the route of the model choice it starts on, `strong` with none. */
export type JobAgentRoute = AgentRouteUse & { agent: AgentChoice };
export const jobRouteOf = (picks: Record<AgentRouteTier, PickedRoute>, choice: AgentRouteTier | undefined): JobAgentRoute => {
  const p = picks[choice ?? 'strong'];
  return { ...p.use, agent: p.agent };
};

/** The map as Settings shows it: every caller's tiers, the kept entry or the shipped default. */
export type AgentRouteEntry = AgentRoute & { source: AgentRouteUse['source'] };
export function agentRouteMap(routes: readonly AgentRoute[]): AgentRouteEntry[] {
  const keys = [...AGENT_ROUTE_CALLERS.flatMap((c) => c.tiers.map((tier) => ({ caller: c.caller, tier }))),
    ...routes.filter((r) => !AGENT_ROUTE_CALLERS.some((c) => c.caller === r.caller)).map((r) => ({ caller: r.caller, tier: r.tier }))];
  return keys.flatMap(({ caller, tier }): AgentRouteEntry[] => {
    const kept = routes.find((r) => r.caller === caller && r.tier === tier);
    if (kept) return [{ ...kept, source: kept.edited ? 'edited' : 'default' }];
    const shipped = DEFAULT_AGENT_ROUTES.find((r) => r.caller === caller && r.tier === tier);
    return shipped ? [{ ...shipped, source: 'shipped' }] : [];
  });
}

export interface AgentRouteRepository {
  /** Every kept entry. */
  list(): AgentRoute[];
  /** Keeps the entry for its caller and tier, over the one kept. */
  put(r: AgentRoute): void;
  /** Puts the shipped default back for a caller and tier (a plugin's own entry is removed). */
  reset(caller: string, tier: AgentRouteTier): void;
}
