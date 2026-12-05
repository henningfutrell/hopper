// The explorer of an audit slice (issue #3232 part 5, design.md "UI audit loop"): it walks the frontier of a target's UI graph
// through the browser driver port only, inside its step, depth and time budget, and never takes an action the safe-action
// guard denies. A slice ends; the next one walks the graph again.
//
// Feature: the explorer walks the frontier
//   Scenario: an empty graph starts at the root and walks the routes the root names, one level at a time
//   Scenario: a state with an id in its route is reached by its path: its parent opened, the guard asked again, the link followed
//   Scenario: a destructive or unknown control is never acted on; a harmless one is clicked, in turn over the visits
//   Scenario: the step, depth and time budgets each end the slice
//   Scenario: a driver that throws is a problem of that state; three in a row end the slice
import { describe, expect, it } from 'vitest';
import type { BrowserDriver, UiAction, UiElement, UiObservation, UiState } from '../../src/domain/ui-audit-graph.ts';
import { parseUiAuditSettings, type UiAuditTarget } from '../../src/domain/ui-audit-settings.ts';
import { foldSlice } from '../../src/domain/ui-audit-slice.ts';
import { NO_UI_CHECKS } from '../../src/domain/plugin-ui-checks.ts';
import { exploreSlice } from '../../src/ui-audit/explorer.ts';

const BASE = 'https://app.example.test';
const AT = '2026-12-04T10:00:00.000Z';

function target(over: Record<string, unknown> = {}): UiAuditTarget {
  const r = parseUiAuditSettings({ targets: [{ name: 'app', baseUrl: BASE, ...over }] });
  if ('error' in r) throw new Error(r.error);
  return r.settings.targets[0]!;
}

const link = (name: string, path: string): UiElement => ({ selector: `a[href="${path}"]`, kind: 'link', name, href: `${BASE}${path}`, enabled: true });
const button = (name: string, extra: Partial<UiElement> = {}): UiElement => ({ selector: `button#${name.replace(/\W/g, '-')}`, kind: 'button', name, enabled: true, ...extra });

const obs = (path: string, elements: UiElement[]): UiObservation =>
  ({ url: `${BASE}${path}`, status: 200, title: path, loadMs: 10, elements, consoleErrors: [], failedRequests: [], overflowX: false, a11y: [] });

/** A fake browser over a map of pages: what it opened and every action it took, in order. */
function fakeBrowser(pages: Record<string, UiElement[]>, o: { throwOn?: string[]; onCall?: () => void } = {}) {
  const calls: string[] = [];
  let at = '/';
  const page = (path: string): UiObservation => {
    if (o.throwOn?.includes(path)) throw new Error(`page ${path} did not load`);
    at = path;
    return obs(path, pages[path] ?? []);
  };
  const driver: BrowserDriver = {
    async open(url) { o.onCall?.(); calls.push(`open ${url}`); return page(new URL(url).pathname); },
    async act(a: UiAction) {
      o.onCall?.();
      calls.push(`${a.verb} ${a.selector}`);
      const e = (pages[at] ?? []).find((x) => x.selector === a.selector);
      return a.verb === 'follow' && e?.href ? page(new URL(e.href).pathname) : page(at);
    },
    async close() { calls.push('close'); },
  };
  return { driver, calls };
}

const SHOP: Record<string, UiElement[]> = {
  '/': [link('Jobs', '/jobs'), link('Help', '/help')],
  '/jobs': [link('Job 17', '/jobs/17'), button('Delete all'), button('Show more')],
  '/jobs/17': [link('Back', '/jobs'), button('Cancel job')],
  '/help': [],
};

describe('the explorer of an audit slice (issue #3232 part 5)', () => {
  it('starts an empty graph at the root and walks the routes it names, one level at a time', async () => {
    const b = fakeBrowser(SHOP);
    const r = await exploreSlice({ target: target(), states: [], driver: b.driver, now: () => new Date(AT) });
    const routes = r.visits.map((v) => new URL(v.observation.url).pathname);
    expect(routes.slice(0, 3)).toEqual(['/', '/help', '/jobs']);
    expect(routes).toContain('/jobs/17');
    expect(r.stopped).toBe('frontier');
    expect(r.problems).toEqual([]);
    // What it saw folds into the graph as the report route folds it.
    const fold = foldSlice(target(), [], r.visits, AT, NO_UI_CHECKS);
    expect(fold.states.map((s) => s.id).sort()).toEqual(['/', '/help', '/jobs', '/jobs/:id']);
    expect(b.calls).not.toContain('close');
  });

  it('reaches a state with an id in its route by its path, and asks the guard again before it follows', async () => {
    const graph = foldSlice(target(), [], [{ observation: obs('/', SHOP['/']!), allowedActions: 2 }, { observation: obs('/jobs', SHOP['/jobs']!), allowedActions: 2, from: '/', action: { verb: 'follow', selector: 'a[href="/jobs"]' } }], AT, NO_UI_CHECKS).states;
    const done = graph.map((s): UiState => (s.id === '/jobs/:id' ? s : { ...s, visits: 5, lastVisitedAt: AT }));
    const b = fakeBrowser(SHOP);
    const r = await exploreSlice({ target: target({ budget: { steps: 2 } }), states: done, driver: b.driver, now: () => new Date(AT) });
    expect(b.calls.slice(0, 2)).toEqual([`open ${BASE}/jobs`, 'follow a[href="/jobs/17"]']);
    expect(r.visits[1]).toMatchObject({ from: '/jobs', action: { verb: 'follow', selector: 'a[href="/jobs/17"]' } });
    expect(new URL(r.visits[1]!.observation.url).pathname).toBe('/jobs/17');

    // The same path, but the link is now named for a destructive act: the guard denies it, and nothing is followed.
    const b2 = fakeBrowser({ ...SHOP, '/jobs': [{ ...link('Delete job 17', '/jobs/17'), selector: 'a[href="/jobs/17"]' }] });
    const r2 = await exploreSlice({ target: target({ budget: { steps: 3 } }), states: done, driver: b2.driver, now: () => new Date(AT) });
    expect(b2.calls.filter((c) => !c.startsWith('open'))).toEqual([]);
    expect(r2.problems).toContainEqual(expect.stringContaining('/jobs/:id'));
  });

  it('never acts on a destructive or unknown control, and clicks a harmless one in turn over the visits', async () => {
    const pages = { '/': [button('Delete all'), button('Cancel'), button('Frobnicate'), button('Show more'), button('Next page'), { ...button('Sign out'), kind: 'other' as const }] };
    const taken: string[] = [];
    for (const visits of [0, 1, 2, 3]) {
      const b = fakeBrowser(pages);
      const states: UiState[] = [{ id: '/', target: 'app', route: '/', depth: 0, firstSeenAt: AT, visits, stale: visits > 0, neverEnabled: [] }];
      await exploreSlice({ target: target({ budget: { steps: 2 } }), states, driver: b.driver, now: () => new Date(AT) });
      taken.push(...b.calls.filter((c) => !c.startsWith('open')));
    }
    expect(taken).toEqual(['click button#Show-more', 'click button#Next-page', 'click button#Show-more', 'click button#Next-page']);
    // An allow-list entry lifts an unknown control, never a destructive word.
    const b = fakeBrowser(pages);
    const r = await exploreSlice({ target: target({ allow: ['click:frobnicate', 'delete'], budget: { steps: 1 } }), states: [], driver: b.driver, now: () => new Date(AT) });
    expect(r.visits[0]!.allowedActions).toBe(3);
  });

  it('ends at its step, depth or time budget', async () => {
    const steps = await exploreSlice({ target: target({ budget: { steps: 2 } }), states: [], driver: fakeBrowser(SHOP).driver, now: () => new Date(AT) });
    expect(steps).toMatchObject({ stopped: 'steps' });
    expect(steps.visits).toHaveLength(2);

    const depth = await exploreSlice({ target: target({ budget: { depth: 1 } }), states: [], driver: fakeBrowser(SHOP).driver, now: () => new Date(AT) });
    expect(depth.visits.map((v) => new URL(v.observation.url).pathname)).not.toContain('/jobs/17');

    let clock = Date.parse(AT);
    const slow = fakeBrowser(SHOP, { onCall: () => { clock += 20_000; } });
    const time = await exploreSlice({ target: target({ budget: { seconds: 30 } }), states: [], driver: slow.driver, now: () => new Date(clock) });
    expect(time.stopped).toBe('time');
    expect(time.visits.length).toBeLessThan(4);
  });

  it('keeps a driver failure as a problem of that state, and ends after three in a row', async () => {
    const one = await exploreSlice({ target: target(), states: [], driver: fakeBrowser(SHOP, { throwOn: ['/help'] }).driver, now: () => new Date(AT) });
    expect(one.problems).toEqual(['/help: page /help did not load']);
    expect(one.visits.map((v) => new URL(v.observation.url).pathname)).toContain('/jobs');

    const fresh = (id: string): UiState => ({ id, target: 'app', route: id, depth: 1, firstSeenAt: AT, visits: 0, stale: false, neverEnabled: [] });
    const states = ['/a', '/b', '/c', '/d'].map(fresh);
    const down = await exploreSlice({ target: target(), states, driver: fakeBrowser(SHOP, { throwOn: ['/a', '/b', '/c', '/d'] }).driver, now: () => new Date(AT) });
    expect(down).toMatchObject({ stopped: 'driver', visits: [] });
    expect(down.problems).toHaveLength(3);
  });
});
