// The UI audit loop's coverage list (issue #3232 part 2, design.md "UI audit loop"): for one target, its UI states as a
// compact list — route, depth, visits, last visit, changed — how many were visited, and the next audit slice's frontier.
import { describe, expect, it } from 'vitest';
import { uiCoverageOf } from '../../src/domain/ui-audit-coverage.ts';
import { rootState, type UiState } from '../../src/domain/ui-audit-graph.ts';
import { parseUiAuditSettings, type UiAuditTarget } from '../../src/domain/ui-audit-settings.ts';

const target = (over: Record<string, unknown> = {}): UiAuditTarget => {
  const p = parseUiAuditSettings({ targets: [{ name: 'app', baseUrl: 'https://app.example.test', ...over }] });
  if ('error' in p) throw new Error(p.error);
  return p.settings.targets[0]!;
};
const NOW = new Date('2026-12-04T12:00:00.000Z');
const state = (id: string, over: Partial<UiState> = {}): UiState => ({ ...rootState('app', '2026-12-04T00:00:00.000Z'), id, route: id, ...over });

describe('the coverage of a target', () => {
  it('is empty with no graph yet: the root is the frontier', () => {
    expect(uiCoverageOf(target(), [], NOW)).toEqual({
      target: 'app', baseUrl: 'https://app.example.test', on: true, states: 0, visited: 0, changed: 0, findings: 0, routes: [], more: 0, frontier: ['/'],
    });
  });

  it('lists each state by route, counts the visited and the changed, and names the frontier best first', () => {
    const states = [
      state('/', { visits: 3, lastVisitedAt: '2026-12-04T11:00:00.000Z', title: 'Home' }),
      state('/jobs', { depth: 1, visits: 1, lastVisitedAt: '2026-12-04T10:00:00.000Z', stale: true }),
      state('/jobs/:id', { depth: 1 }),
      state('/deep', { depth: 9 }),
    ];
    const c = uiCoverageOf(target({ budget: { steps: 2, depth: 6 } }), states, NOW);
    expect(c).toMatchObject({ states: 4, visited: 2, changed: 1, more: 0, lastVisitedAt: '2026-12-04T11:00:00.000Z' });
    expect(c.routes.map((r) => r.route)).toEqual(['/', '/deep', '/jobs', '/jobs/:id']);
    expect(c.routes[0]).toEqual({ route: '/', depth: 0, visits: 3, lastVisitedAt: '2026-12-04T11:00:00.000Z', changed: false, title: 'Home' });
    expect(c.frontier).toEqual(['/jobs/:id', '/jobs']);
  });

  it('lists at most 500 routes and counts the rest', () => {
    const states = Array.from({ length: 502 }, (_, i) => state(`/r${String(i).padStart(3, '0')}`));
    const c = uiCoverageOf(target(), states, NOW);
    expect(c.routes).toHaveLength(500);
    expect(c.more).toBe(2);
  });

  it('names the open findings beside each route, and counts them', () => {
    const states = [state('/', { visits: 1 }), state('/jobs', { depth: 1, visits: 1 })];
    const c = uiCoverageOf(target(), states, NOW, new Map([['/jobs', 2], ['/gone', 1]]));
    expect(c.findings).toBe(3);
    expect(c.routes.map((r) => [r.route, r.findings])).toEqual([['/', undefined], ['/jobs', 2]]);
  });
});
