// The UI graph (issue #3232, design.md "UI audit loop"): the UI audit loop's lasting model of one target app — its **UI
// states** (today one per route, its ids folded to `:id`), the controls each shows, and the **UI transitions** an action
// took between them. A **browser driver** (the port below) answers a **UI observation** of a page; a visit folds it into the
// state and adds the routes its links name; the **frontier** orders the states for the next **audit slice**: never visited
// first, then changed (a new fingerprint or a deploy), then the longest unseen. It is never empty while the graph holds a
// state, so the loop walks the app again and again as it grows, and never ends because one pass found nothing new. Pure.
import { createHash } from 'node:crypto';

export type UiElementKind = 'link' | 'button' | 'input' | 'select' | 'form' | 'other';
/** One control a page shows: its selector, kind, accessible name, and what it names (a link's href, a form's action). */
export interface UiElement {
  selector: string;
  kind: UiElementKind;
  name: string;
  role?: string;
  href?: string;
  /** An input's type (`text`, `search`, `password`, …). */
  type?: string;
  formAction?: string;
  method?: string;
  enabled: boolean;
}

/** What the explorer does to a control: follow a link, click, fill or pick a value, submit a form. */
export type UiVerb = 'follow' | 'click' | 'fill' | 'select' | 'submit';
export interface UiAction { verb: UiVerb; selector: string }

/** What a browser driver saw of one page: no page text but its title, and no request body. */
export interface UiObservation {
  url: string;
  /** The page's own HTTP status; 0 when it did not load. */
  status: number;
  title: string;
  loadMs: number;
  elements: UiElement[];
  consoleErrors: string[];
  failedRequests: { url: string; status: number }[];
  /** The page is wider than its viewport. */
  overflowX: boolean;
  /** Accessibility rules a check in the box (axe, or the driver's own) found broken, by the element's selector. */
  a11y: { selector: string; rule: string }[];
  /** The page's full height and its viewport's, in CSS pixels, when the driver measured them (issue #3293, for the advisors). */
  pageHeight?: number;
  viewportHeight?: number;
  /** The colors the page shows (text and backgrounds of its visible elements, `#rrggbb`), most used first, when measured (issue #3293). */
  colors?: string[];
}

/** A UI state as kept: one route of one target. `stale`: changed since its last visit (its fingerprint, or a deploy). */
export interface UiState {
  id: string;
  target: string;
  route: string;
  depth: number;
  firstSeenAt: string;
  visits: number;
  lastVisitedAt?: string;
  fingerprint?: string;
  changedAt?: string;
  stale: boolean;
  title?: string;
  /** The selectors of the controls seen disabled on every visit so far. */
  neverEnabled: string[];
  /** The state and action it was first reached by: the path to reproduce it. */
  via?: { from: string; action: UiAction };
}

export interface UiTransition { target: string; from: string; to: string; action: UiAction; at: string }

/** An audit slice's bounds: the most states it visits, and the deepest it goes. Its time bound is its runner's. */
export interface UiSliceBudget { steps: number; depth: number }

/**
 * The browser driver port (issue #3232): what the explorer asks of Playwright, Puppeteer or Selenium. It runs in a box,
 * never on the hopper's host; a driver plugin implements it, and the explorer talks to nothing else.
 */
export interface BrowserDriver {
  open(url: string): Promise<UiObservation>;
  act(action: UiAction): Promise<UiObservation>;
  /**
   * Types `value` into the field `selector` names (part 9): a target's login, read from the vault for the slice. The value is
   * a secret: the driver never logs it, never keeps it, and never puts it in an observation or an error. Optional: a driver
   * without it cannot log in, and a target with a login does not run on it.
   */
  fillSecret?(selector: string, value: string): Promise<void>;
  close(): Promise<void>;
}

/** The UI graph as kept, one target's states and transitions (`src/store/ui-graph.ts`). */
export interface UiGraphRepository {
  /** Add or replace each state, by its target and id. */
  putStates(states: UiState[]): void;
  /** Keep one transition per target, from and action: the newest replaces it. */
  putTransition(t: UiTransition): void;
  states(target: string): UiState[];
  transitions(target: string): UiTransition[];
  /** The targets that hold a graph, by name. */
  targets(): string[];
  /** Remove a target's graph: its states, transitions and deploy mark. */
  drop(target: string): void;
  /** The target's kept deploy mark (part 5): the fingerprint of its last deploy, and when it was seen. */
  deploy(target: string): { fingerprint: string; seenAt: string } | undefined;
  /** Keep the target's deploy mark, replacing the one before. */
  putDeploy(target: string, fingerprint: string, at: string): void;
  /** The target's newest audit slice run (part 6): which hopper took it, when, and how it ended. */
  run(target: string): UiAuditRun | undefined;
  /**
   * Take the target's next run: true only when the newest run is still the one started at `prev` (undefined: none), so of two
   * hoppers that read the same run only one takes the next.
   */
  claimRun(run: { target: string; holder: string; startedAt: string }, prev: string | undefined): boolean;
  /** How the run started at `startedAt` ended; nothing when a newer run took its place. */
  endRun(target: string, startedAt: string, end: Omit<UiAuditRun, 'target' | 'holder' | 'startedAt'>): void;
}

/**
 * One audit slice run of a target (part 6), as its runner claimed and ended it: `stopped`, why its slice ended (the explorer's
 * reason, `failed` when it could not run, `stopped` when the hopper stopped), `visits`, how many it kept; `problem`, why it failed.
 */
export interface UiAuditRun {
  target: string; holder: string; startedAt: string;
  endedAt?: string; stopped?: string; visits?: number; problem?: string;
}

const ID_SEGMENT = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24,})$/i;

/** The route of a URL on the target: its path, no query or fragment, ids folded to `:id`; none for another origin. */
export function routeOf(url: string, base: string): string | undefined {
  let u: URL;
  try { u = new URL(url, base); } catch { return undefined; }
  if (u.origin !== new URL(base).origin) return undefined;
  const parts = u.pathname.split('/').filter(Boolean).map((p) => (ID_SEGMENT.test(p) ? ':id' : p));
  return `/${parts.join('/')}`;
}

/** The first state of a target: its root route, not yet visited. */
export const rootState = (target: string, at: string): UiState =>
  ({ id: '/', target, route: '/', depth: 0, firstSeenAt: at, visits: 0, stale: false, neverEnabled: [] });

/** A page's shape, 16 hex characters: its controls' kinds, names and routes. Not its title or text, which change often. */
export function fingerprintOf(obs: UiObservation): string {
  const parts = obs.elements.map((e) => `${e.kind}|${e.role ?? ''}|${e.name}|${e.href ? routeOf(e.href, obs.url) ?? 'out' : ''}`).sort();
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}

/**
 * Fold a visit of `state` into it, and the routes its links name that `known` does not hold yet, one level deeper, each
 * reached by following that link. `changed`: the state had a fingerprint and it is another now.
 */
export function applyVisit(state: UiState, obs: UiObservation, base: string, at: string, known: readonly UiState[]): { state: UiState; discovered: UiState[]; changed: boolean } {
  const fingerprint = fingerprintOf(obs);
  const changed = state.fingerprint !== undefined && state.fingerprint !== fingerprint;
  const disabled = obs.elements.filter((e) => !e.enabled).map((e) => e.selector);
  const neverEnabled = state.visits === 0 ? disabled : state.neverEnabled.filter((s) => disabled.includes(s));
  const next: UiState = {
    ...state, visits: state.visits + 1, lastVisitedAt: at, fingerprint, stale: false, title: obs.title, neverEnabled,
    ...(changed ? { changedAt: at } : {}),
  };
  const seen = new Set([state.id, ...known.map((s) => s.id)]);
  const discovered: UiState[] = [];
  for (const e of obs.elements) {
    const route = e.kind === 'link' && e.href ? routeOf(e.href, base) : undefined;
    if (route === undefined || seen.has(route)) continue;
    seen.add(route);
    discovered.push({ id: route, target: state.target, route, depth: state.depth + 1, firstSeenAt: at, visits: 0, stale: false, neverEnabled: [], via: { from: state.id, action: { verb: 'follow', selector: e.selector } } });
  }
  return { state: next, discovered, changed };
}

/** After a deploy (a new deploy fingerprint of the target), every state is changed until it is visited again. */
export const deployChanged = (states: readonly UiState[]): UiState[] => states.map((s) => ({ ...s, stale: true }));

const HOUR = 3_600_000;
/** A state's score: never visited 1000 (less 10 a level), changed 500, else the hours since its last visit (at most 400). */
function scoreOf(s: UiState, now: Date): number {
  if (s.visits === 0) return 1000 - 10 * s.depth;
  if (s.stale) return 500;
  const since = s.lastVisitedAt ? (now.getTime() - Date.parse(s.lastVisitedAt)) / HOUR : 400;
  return Math.min(400, Math.max(0, Number.isFinite(since) ? since : 400));
}

/** The frontier of one audit slice: states no deeper than the budget's depth, best first, at most its steps. */
export function frontierOf(states: readonly UiState[], now: Date, budget: UiSliceBudget): UiState[] {
  return states.filter((s) => s.depth <= budget.depth)
    .map((s) => ({ s, score: scoreOf(s, now) }))
    .sort((a, b) => b.score - a.score || a.s.visits - b.s.visits || a.s.id.localeCompare(b.s.id))
    .slice(0, budget.steps).map((x) => x.s);
}
