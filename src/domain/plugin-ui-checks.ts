// A UI check kept by a plugin (issue #3294 part 5, design.md "The UI check role"): the `ui-check` role. A UI check looks at
// one visit of a UI state that an audit slice made and answers what it finds wrong there, each a short text. The nine
// mechanical checks of the UI audit loop (issue #3232) are bundled plugins of this role, each named after its check; a target's
// `checks` names the instances it runs. A check is synchronous and does no I/O: the slice folds into the UI graph in one
// transaction, and a check that must read or ask something is an advisor (issue #3293). The hopper bounds each answer, so a
// plugin cannot fill Intake. Pure.
import type { UiAction, UiObservation } from './ui-audit-graph.ts';

/** The UI state a visit reached, as the check sees it: its id and route, its visits so far, how it was first reached. */
export interface UiCheckState {
  id: string; route: string;
  /** Its visits, this one included. */
  visits: number;
  /** The controls seen disabled on every visit so far. */
  neverEnabled: string[];
  /** The state it was first reached from, and the action taken there. */
  via?: { from: string; action: UiAction };
}

/** One visit a UI check looks at: the target, the state, what the browser driver saw, the target's slow bound, and how many actions the safe-action guard allows here. */
export interface UiCheckVisit { target: string; state: UiCheckState; observation: UiObservation; slowMs: number; allowedActions: number }

/** One thing a check found: its text, which the hopper scrubs; `onFrom`: about the state the visit came from (a broken link is on the page that holds it). */
export interface UiCheckResult { detail: string; onFrom?: boolean }

/** The port of the `ui-check` role. A throw or an answer out of bounds: no finding from it on that visit. */
export interface UiCheck {
  name: string;
  inspect(visit: UiCheckVisit): UiCheckResult[];
}

/** What one check found on one visit, by the instance's name. */
export interface UiCheckHit { check: string; detail: string; onFrom?: boolean }

/** Runs the named checks on a visit; why any gave nothing goes to `problems`. */
export type UiInspect = (visit: UiCheckVisit, checks: readonly string[]) => { hits: UiCheckHit[]; problems: string[] };

/** An inspector that runs no check: a fold that only follows the graph (the explorer's own copy). */
export const NO_UI_CHECKS: UiInspect = () => ({ hits: [], problems: [] });

/** The most results one check gives on one visit, and the longest text of one. */
export const MAX_UI_CHECK_RESULTS = 50;
export const MAX_UI_CHECK_DETAIL = 1000;

/** Why `v` is no answer of a UI check within bounds; undefined: it is one. */
export function uiCheckResultsProblem(v: unknown): string | undefined {
  if (!Array.isArray(v)) return 'no list of results';
  if (v.length > MAX_UI_CHECK_RESULTS) return `more than ${MAX_UI_CHECK_RESULTS} results`;
  for (const r of v as unknown[]) {
    if (typeof r !== 'object' || r === null || Array.isArray(r)) return 'a result that is no object';
    const { detail, onFrom, ...rest } = r as Record<string, unknown>;
    if (Object.keys(rest).length) return `a result with a field other than detail and onFrom: ${Object.keys(rest)[0]}`;
    if (typeof detail !== 'string' || detail.trim() === '' || detail.length > MAX_UI_CHECK_DETAIL) return `a result whose detail is not 1-${MAX_UI_CHECK_DETAIL} characters`;
    if (onFrom !== undefined && typeof onFrom !== 'boolean') return 'a result whose onFrom is no boolean';
  }
  return undefined;
}

/** A page that is not there (404, 410): only a broken-link check finds anything on it. */
export const pageMissing = (o: Pick<UiObservation, 'status'>): boolean => o.status === 404 || o.status === 410;
