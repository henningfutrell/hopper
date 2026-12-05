// An audit slice's report (issue #3232 part 3, design.md "UI audit loop"): what the explorer saw on each visit of one slice,
// sent by its runner, folded into the target's UI graph. Each visit updates its UI state and adds the routes it names
// (`applyVisit`), keeps the UI transition that reached it when it came from a state the graph holds, and answers the UI
// findings of the target's checks (`findingsOf`): the `ui-check` plugins it names, through `inspect` (issue #3294 part 5). A
// visit off the target's origin changes nothing. The open findings by
// state, read from the target's Signals, for the coverage list. Pure.
import { findingsOf, type UiFinding } from './ui-audit-findings.ts';
import { applyVisit, routeOf, type UiAction, type UiObservation, type UiState, type UiTransition } from './ui-audit-graph.ts';
import type { UiAuditTarget } from './ui-audit-settings.ts';
import type { UiInspect } from './plugin-ui-checks.ts';
import type { IntakeSignal } from './signals.ts';

/** One visit of an audit slice: what the driver saw, how many actions the guard allowed there, and how it got there. */
export interface UiVisit {
  observation: UiObservation;
  allowedActions: number;
  /** The state it came from, and the action it took there; absent for a direct open. */
  from?: string;
  action?: UiAction;
}

/** What a slice changed: each state it touched (to keep), its transitions, its findings, and its counts. */
export interface UiSliceFold {
  states: UiState[];
  transitions: UiTransition[];
  findings: UiFinding[];
  visited: number;
  discovered: number;
  changed: number;
  /** Visits off the target's origin: not kept. */
  skipped: number;
  /** Why a check the target names gave no finding on a visit (for the log), each once. */
  problems: string[];
}

export function foldSlice(t: UiAuditTarget, known: readonly UiState[], visits: readonly UiVisit[], at: string, inspect: UiInspect): UiSliceFold {
  const graph = new Map(known.map((s) => [s.id, s]));
  const touched = new Set<string>(), transitions: UiTransition[] = [], findings: UiFinding[] = [], problems = new Set<string>();
  let visited = 0, discovered = 0, changed = 0, skipped = 0;
  for (const v of visits) {
    const route = routeOf(v.observation.url, t.baseUrl);
    if (route === undefined) { skipped++; continue; }
    const from = v.from !== undefined && v.action ? graph.get(v.from) : undefined;
    const reached = from && v.action ? { from: from.id, action: v.action } : undefined;
    const state = graph.get(route) ?? {
      id: route, target: t.name, route, depth: from ? from.depth + 1 : 0, firstSeenAt: at, visits: 0, stale: false, neverEnabled: [],
      ...(reached ? { via: reached } : {}),
    };
    const r = applyVisit(state, v.observation, t.baseUrl, at, [...graph.values()]);
    for (const s of [r.state, ...r.discovered]) { graph.set(s.id, s); touched.add(s.id); }
    visited++; discovered += r.discovered.length; if (r.changed) changed++;
    if (reached) transitions.push({ target: t.name, from: reached.from, to: route, action: reached.action, at });
    const found = findingsOf(r.state, v.observation, { target: t.name, checks: t.checks, slowMs: t.slowMs, allowedActions: v.allowedActions }, inspect);
    for (const f of found.findings) if (!findings.some((x) => x.key === f.key)) findings.push(f);
    for (const x of found.problems) problems.add(x);
  }
  return { states: [...touched].map((id) => graph.get(id)!), transitions, findings, visited, discovered, changed, skipped, problems: [...problems] };
}

/** The open findings of a target by state id: its Signals still pending or approved, never a declined one. */
export function findingCountsOf(target: string, signals: readonly IntakeSignal[]): Map<string, number> {
  const prefix = `ui-audit:${target}:`, out = new Map<string, number>();
  for (const s of signals) {
    if (!s.key.startsWith(prefix) || (s.trust !== 'pending' && s.trust !== 'approved')) continue;
    // The key is `ui-audit:<target>:<check>:<state>:<hash>`: the state is between the check and the hash, and may hold `:`.
    const rest = s.key.slice(prefix.length), state = rest.slice(rest.indexOf(':') + 1, rest.lastIndexOf(':'));
    if (state) out.set(state, (out.get(state) ?? 0) + 1);
  }
  return out;
}
