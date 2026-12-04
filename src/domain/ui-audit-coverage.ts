// The UI audit loop's coverage list (issue #3232 part 2, design.md "UI audit loop"; a compact list, issue #2353): for one
// UI audit target, its UI states by route — depth, visits, last visit, changed since — how many were visited and changed,
// and the frontier of its next audit slice. At most 500 routes, the rest counted. Pure.
import { frontierOf, type UiState } from './ui-audit-graph.ts';
import type { UiAuditTarget } from './ui-audit-settings.ts';

export interface UiCoverageRoute { route: string; depth: number; visits: number; lastVisitedAt?: string; changed: boolean; title?: string }

export interface UiCoverage {
  target: string;
  baseUrl: string;
  on: boolean;
  states: number;
  visited: number;
  changed: number;
  lastVisitedAt?: string;
  routes: UiCoverageRoute[];
  /** The routes not listed. */
  more: number;
  /** The next audit slice's states, best first; the root while the graph is empty. */
  frontier: string[];
}

const MAX_ROUTES = 500;

export function uiCoverageOf(t: UiAuditTarget, states: readonly UiState[], now: Date): UiCoverage {
  const sorted = [...states].sort((a, b) => a.route.localeCompare(b.route));
  const visited = states.filter((s) => s.visits > 0);
  const last = visited.map((s) => s.lastVisitedAt).filter((x): x is string => x !== undefined).sort().at(-1);
  const routes = sorted.slice(0, MAX_ROUTES).map((s): UiCoverageRoute => ({
    route: s.route, depth: s.depth, visits: s.visits, ...(s.lastVisitedAt ? { lastVisitedAt: s.lastVisitedAt } : {}),
    changed: s.stale, ...(s.title !== undefined ? { title: s.title } : {}),
  }));
  return {
    target: t.name, baseUrl: t.baseUrl, on: t.on, states: states.length, visited: visited.length,
    changed: states.filter((s) => s.stale).length, ...(last ? { lastVisitedAt: last } : {}), routes,
    more: Math.max(0, sorted.length - MAX_ROUTES),
    frontier: states.length === 0 ? ['/'] : frontierOf(states, now, t.budget).map((s) => s.route),
  };
}
