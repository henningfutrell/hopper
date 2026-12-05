// The explorer of one audit slice (issue #3232 part 5, design.md "UI audit loop"): it walks the frontier of a target's UI
// graph through the browser driver port only (`BrowserDriver`; the plugin behind it is Playwright, Puppeteer or Selenium,
// and runs against a browser in a box, never on the hopper's host), and answers the visits of an audit slice report, as
// `POST /ui/api/ui-audit/slices` takes them.
//
// Each step it takes the best state of the frontier the slice has not seen yet, recomputed as the visits add routes, so a
// slice on an empty graph walks out from the root one level at a time. A route with an id (`:id`) cannot be opened by
// itself: it is reached by its path (`via`) — its parent opened, the control found on the page, the safe-action guard asked
// again, then the action. On a state it opened it takes one more action, a harmless click the guard allows, in turn over
// the state's visits, so each tab and "show more" is tried across slices. Never an action the guard denies: a destructive
// word, an unknown mutating control, a link off the target's origin. It ends at its step, depth or time budget, when no
// state is left to visit, or after three driver failures in a row; the next slice walks the graph again.
import { guardAction, type UiActionPolicy } from '../domain/ui-audit-guard.ts';
import { frontierOf, rootState, routeOf, type BrowserDriver, type UiAction, type UiElement, type UiObservation, type UiState, type UiVerb } from '../domain/ui-audit-graph.ts';
import type { UiAuditTarget } from '../domain/ui-audit-settings.ts';
import { foldSlice, type UiVisit } from '../domain/ui-audit-slice.ts';
import { NO_UI_CHECKS } from '../domain/plugin-ui-checks.ts';

/** Why a slice ended: its steps or time ran out, no state was left to visit, or the driver failed three times in a row. */
export type SliceStop = 'steps' | 'time' | 'frontier' | 'driver';

export interface SliceExploration {
  visits: UiVisit[];
  stopped: SliceStop;
  /** What could not be visited, and why: `<route>: <reason>`. For the runner's log, never a finding. */
  problems: string[];
}

export interface ExploreOptions {
  target: UiAuditTarget;
  /** The target's UI graph as kept; empty: the slice starts at the root. */
  states: readonly UiState[];
  /** One browser session; the caller opens and closes it. */
  driver: BrowserDriver;
  /** The harmless actions the behavior taxonomy names (issue #3294 part 3); absent: all of them. */
  harmless?: readonly string[];
  now?: () => Date;
}

/** Driver failures in a row that end a slice: the browser or the target is down. */
const FAILURES_TO_STOP = 3;

/** The verb the explorer would use on a control of this kind. */
const verbOf = (e: UiElement): UiVerb =>
  e.kind === 'link' ? 'follow' : e.kind === 'input' ? 'fill' : e.kind === 'select' ? 'select' : e.kind === 'form' ? 'submit' : 'click';

/** The actions the safe-action guard allows on a page, each control with its own verb. */
export function allowedActionsOf(obs: UiObservation, base: string, policy: UiActionPolicy): UiAction[] {
  return obs.elements.filter((e) => guardAction(verbOf(e), e, base, policy).allowed).map((e) => ({ verb: verbOf(e), selector: e.selector }));
}

export async function exploreSlice(o: ExploreOptions): Promise<SliceExploration> {
  const { target: t } = o;
  const now = o.now ?? (() => new Date());
  const policy: UiActionPolicy = { allow: t.allow, deny: t.deny, allowOrigins: t.allowOrigins, ...(o.harmless ? { harmless: o.harmless } : {}) };
  const origin = new URL(t.baseUrl).origin;
  const deadline = now().getTime() + t.budget.seconds * 1000;
  const graph = new Map<string, UiState>((o.states.length > 0 ? o.states : [rootState(t.name, now().toISOString())]).map((s) => [s.id, s]));
  const seen = new Set<string>(), visits: UiVisit[] = [], problems: string[] = [];

  /** Keeps a visit and folds it into the slice's own copy of the graph, so the frontier grows as it walks. */
  const visit = (observation: UiObservation, from?: string, action?: UiAction): UiObservation => {
    const v: UiVisit = { observation, allowedActions: allowedActionsOf(observation, t.baseUrl, policy).length, ...(from !== undefined && action ? { from, action } : {}) };
    visits.push(v);
    for (const s of foldSlice(t, [...graph.values()], [v], now().toISOString(), NO_UI_CHECKS).states) graph.set(s.id, s);
    const route = routeOf(observation.url, t.baseUrl);
    if (route !== undefined) seen.add(route);
    return observation;
  };
  const room = (): boolean => visits.length < t.budget.steps;
  const urlOf = (route: string): string => (route === '/' ? t.baseUrl || origin : `${origin}${route}`);

  /** Takes `action` on the page `obs` shows only when the control is there and the guard allows it now. */
  const guarded = (obs: UiObservation, action: UiAction): string | undefined => {
    const e = obs.elements.find((x) => x.selector === action.selector);
    if (!e) return 'its control is not on the page';
    const verdict = guardAction(action.verb, e, t.baseUrl, policy);
    return verdict.allowed ? undefined : `the safe-action guard denies ${action.verb}: ${verdict.reason}`;
  };

  /** Reaches `s` and visits it; a reason when it cannot be reached. */
  const reach = async (s: UiState): Promise<string | undefined> => {
    if (!s.route.includes(':id')) {
      const obs = visit(await o.driver.open(urlOf(s.route)));
      // One harmless action more, in turn over the state's visits.
      const clicks = allowedActionsOf(obs, t.baseUrl, policy).filter((a) => a.verb === 'click');
      const route = routeOf(obs.url, t.baseUrl);
      if (clicks.length > 0 && route !== undefined && room()) {
        const click = clicks[s.visits % clicks.length]!;
        visit(await o.driver.act(click), route, click);
      }
      return undefined;
    }
    const parent = s.via ? graph.get(s.via.from) : undefined;
    if (!s.via || !parent || parent.route.includes(':id')) return 'no path reaches it from a route the explorer can open';
    const page = visit(await o.driver.open(urlOf(parent.route)));
    const no = guarded(page, s.via.action);
    if (no) return no;
    if (!room()) return undefined;
    visit(await o.driver.act(s.via.action), parent.id, s.via.action);
    return undefined;
  };

  let failures = 0;
  let stopped: SliceStop = 'steps';
  while (room()) {
    if (now().getTime() >= deadline) { stopped = 'time'; break; }
    const next = frontierOf([...graph.values()].filter((s) => !seen.has(s.id)), now(), { steps: 1, depth: t.budget.depth })[0];
    if (!next) { stopped = 'frontier'; break; }
    seen.add(next.id);
    try {
      const no = await reach(next);
      if (no) problems.push(`${next.route}: ${no}`);
      failures = 0;
    } catch (e) {
      problems.push(`${next.route}: ${(e as Error).message}`);
      if (++failures >= FAILURES_TO_STOP) { stopped = 'driver'; break; }
    }
  }
  return { visits, stopped, problems };
}
