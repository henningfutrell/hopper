// The agent routes (issue #3329) as Settings edits them: one entry's draft — its model, effort and fallback model — checked,
// and the body a save sends. Harness and provider: the one local harness the hopper runs for these calls. Pure.

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export interface AgentChoice { harness: string; provider: string; model?: string; effort?: string }
export interface AgentRouteEntry { caller: string; tier: 'cheap' | 'strong'; agent: AgentChoice; fallback?: AgentChoice; edited?: { at: string; by: string }; source: 'edited' | 'default' | 'shipped' }
export interface AgentRouteCaller { caller: string; tiers: readonly string[]; what: string; open?: boolean }
export interface AgentRoutesView { routes: AgentRouteEntry[]; callers: AgentRouteCaller[]; tierModels: Record<string, string> }

/** One entry as its row edits it: `''` is none (the caller's own model, the harness's own effort, no fallback). */
export interface AgentRouteDraft { model: string; effort: string; fallbackModel: string; fallbackEffort: string }

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:[\]/-]{0,127}$/;
const CLAUDE = { harness: 'claude-code', provider: 'anthropic' };

export const draftOf = (e: AgentRouteEntry): AgentRouteDraft => ({
  model: e.agent.model ?? '', effort: e.agent.effort ?? '', fallbackModel: e.fallback ? (e.fallback.model ?? '') : '', fallbackEffort: e.fallback?.effort ?? '',
});

const choice = (model: string, effort: string): AgentChoice => ({ ...CLAUDE, ...(model.trim() ? { model: model.trim() } : {}), ...(effort ? { effort } : {}) });

/** The body that saves the draft, or why it cannot be saved; no body: nothing changed. */
export function agentRouteSave(e: AgentRouteEntry, d: AgentRouteDraft): { ok: true; body?: { caller: string; tier: string; agent: AgentChoice; fallback: AgentChoice | null } } | { ok: false; error: string } {
  for (const m of [d.model, d.fallbackModel]) if (m.trim() && !MODEL.test(m.trim())) return { ok: false, error: `${m.trim()} is not a model name.` };
  for (const x of [d.effort, d.fallbackEffort]) if (x && !(EFFORTS as readonly string[]).includes(x)) return { ok: false, error: `${x} is not an effort.` };
  if (!d.fallbackModel.trim() && d.fallbackEffort) return { ok: false, error: 'Name a fallback model for a fallback effort.' };
  const was = draftOf(e);
  if (JSON.stringify({ ...was, model: was.model.trim() }) === JSON.stringify({ ...d, model: d.model.trim(), fallbackModel: d.fallbackModel.trim() })) return { ok: true };
  return { ok: true, body: { caller: e.caller, tier: e.tier, agent: choice(d.model, d.effort), fallback: d.fallbackModel.trim() ? choice(d.fallbackModel, d.fallbackEffort) : null } };
}

/** What a row says of its model: the route's, else the caller's own, else the tier's; for an open caller (a run), else the job's routing's. */
export const modelLabel = (e: AgentRouteEntry, tierModels: Record<string, string>, open = false): string =>
  e.agent.model ?? `the caller's own, else ${open ? "the job's routing" : tierModels[e.tier] ?? e.tier}`;

/** Whether a caller's model stays open (a run's): its own entry says so, else its kind's (`conductor:*` for `conductor:<id>`). */
export const isOpen = (callers: readonly AgentRouteCaller[], caller: string): boolean => {
  const kind = caller.includes(':') ? `${caller.slice(0, caller.indexOf(':'))}:*` : undefined;
  return (callers.find((c) => c.caller === caller) ?? callers.find((c) => c.caller === kind))?.open === true;
};
