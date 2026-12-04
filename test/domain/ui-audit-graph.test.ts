// The UI graph of the UI audit loop (issue #3232, design.md "UI audit loop"): routes become states, a visit adds the states
// its links name and marks a changed fingerprint, and the frontier puts new, changed and long-unseen corners first.
import { describe, expect, it } from 'vitest';
import { applyVisit, deployChanged, fingerprintOf, frontierOf, routeOf, rootState, type UiObservation, type UiState } from '../../src/domain/ui-audit-graph.ts';

const BASE = 'https://app.example.test';
const obs = (over: Partial<UiObservation> = {}): UiObservation => ({
  url: `${BASE}/`, status: 200, title: 'Home', loadMs: 100, consoleErrors: [], failedRequests: [], overflowX: false, a11y: [],
  elements: [
    { selector: 'a#jobs', kind: 'link', name: 'Jobs', href: `${BASE}/jobs`, enabled: true },
    { selector: 'a#job', kind: 'link', name: 'Job 17', href: `${BASE}/jobs/17?tab=log#top`, enabled: true },
    { selector: 'a#out', kind: 'link', name: 'Docs', href: 'https://other.example.test/docs', enabled: true },
  ],
  ...over,
});

describe('routes', () => {
  it('keeps the path only, folds ids, and refuses another origin', () => {
    expect(routeOf(`${BASE}/jobs/17?tab=log#top`, BASE)).toBe('/jobs/:id');
    expect(routeOf(`${BASE}/jobs/0f8fad5b-d9cb-469f-a165-70867728950e/`, BASE)).toBe('/jobs/:id');
    expect(routeOf('/settings', BASE)).toBe('/settings');
    expect(routeOf('https://other.example.test/docs', BASE)).toBeUndefined();
    expect(routeOf('javascript:void(0)', BASE)).toBeUndefined();
  });
});

describe('a visit', () => {
  it('records the visit and adds each same-origin route its links name once, one level deeper', () => {
    const root = rootState('app', '2026-12-04T00:00:00.000Z');
    const v = applyVisit(root, obs(), BASE, '2026-12-04T01:00:00.000Z', []);
    expect(v.state).toMatchObject({ visits: 1, lastVisitedAt: '2026-12-04T01:00:00.000Z', stale: false, title: 'Home' });
    expect(v.state.fingerprint).toBe(fingerprintOf(obs()));
    expect(v.discovered.map((s) => [s.id, s.depth])).toEqual([['/jobs', 1], ['/jobs/:id', 1]]);
    const again = applyVisit(v.state, obs(), BASE, '2026-12-04T02:00:00.000Z', v.discovered);
    expect(again.discovered).toEqual([]);
    expect(again.changed).toBe(false);
  });

  it('marks a changed fingerprint, but not a change of text only', () => {
    const first = applyVisit(rootState('app', 't0'), obs(), BASE, 't1', []).state;
    expect(fingerprintOf(obs({ title: 'Home (3)' }))).toBe(fingerprintOf(obs()));
    const changed = applyVisit(first, obs({ elements: [...obs().elements, { selector: 'button#new', kind: 'button', name: 'New', enabled: true }] }), BASE, 't2', []);
    expect(changed).toMatchObject({ changed: true, state: { changedAt: 't2' } });
  });

  it('keeps the controls never enabled over every visit', () => {
    const off = { selector: 'button#save', kind: 'button' as const, name: 'Save', enabled: false };
    let s = rootState('app', 't0');
    s = applyVisit(s, obs({ elements: [off] }), BASE, 't1', []).state;
    s = applyVisit(s, obs({ elements: [off] }), BASE, 't2', []).state;
    expect(s.neverEnabled).toEqual(['button#save']);
    s = applyVisit(s, obs({ elements: [{ ...off, enabled: true }] }), BASE, 't3', []).state;
    expect(s.neverEnabled).toEqual([]);
  });
});

describe('the frontier', () => {
  const state = (id: string, over: Partial<UiState> = {}): UiState => ({ ...rootState('app', 't0'), id, route: id, ...over });
  const now = new Date('2026-12-04T12:00:00.000Z');

  it('puts never visited first, shallow before deep, then changed, then the longest unseen', () => {
    const states = [
      state('/seen-long-ago', { visits: 3, lastVisitedAt: '2026-12-01T12:00:00.000Z' }),
      state('/seen-now', { visits: 1, lastVisitedAt: '2026-12-04T11:59:00.000Z' }),
      state('/new-deep', { depth: 4 }),
      state('/new', { depth: 1 }),
      state('/changed', { visits: 5, lastVisitedAt: '2026-12-04T11:00:00.000Z', stale: true }),
    ];
    expect(frontierOf(states, now, { steps: 10, depth: 10 }).map((s) => s.id))
      .toEqual(['/new', '/new-deep', '/changed', '/seen-long-ago', '/seen-now']);
  });

  it('keeps to the slice: no state deeper than the depth, at most the steps', () => {
    const states = [state('/a', { depth: 1 }), state('/b', { depth: 2 }), state('/c', { depth: 3 })];
    expect(frontierOf(states, now, { steps: 1, depth: 2 }).map((s) => s.id)).toEqual(['/a']);
    expect(frontierOf(states, now, { steps: 5, depth: 2 }).map((s) => s.id)).toEqual(['/a', '/b']);
  });

  it('is never empty while the graph holds a state: a walked graph is walked again', () => {
    const states = [state('/a', { visits: 9, lastVisitedAt: '2026-12-04T11:59:59.000Z' })];
    expect(frontierOf(states, now, { steps: 5, depth: 5 })).toHaveLength(1);
  });

  it('after a deploy, every state is changed until it is visited again', () => {
    const states = deployChanged([state('/a', { visits: 1, lastVisitedAt: 't1' })]);
    expect(states[0]!.stale).toBe(true);
  });
});
