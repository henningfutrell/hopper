// An audit slice's report folded into the UI graph (issue #3232 part 3, design.md "UI audit loop"): each visit updates its
// UI state, adds the routes it names, keeps the transition that reached it, and answers its UI findings; a visit off the
// target's origin changes nothing.
import { describe, expect, it } from 'vitest';
import { foldSlice, findingCountsOf, type UiVisit } from '../../src/domain/ui-audit-slice.ts';
import { rootState, type UiObservation } from '../../src/domain/ui-audit-graph.ts';
import { parseUiAuditSettings, type UiAuditTarget } from '../../src/domain/ui-audit-settings.ts';
import type { IntakeSignal } from '../../src/domain/signals.ts';
import { bundledInspect } from '../support/ui-checks.ts';

const BASE = 'https://app.example.test';
const target = (over: Record<string, unknown> = {}): UiAuditTarget => {
  const p = parseUiAuditSettings({ targets: [{ name: 'app', baseUrl: BASE, ...over }] });
  if ('error' in p) throw new Error(p.error);
  return p.settings.targets[0]!;
};
const inspect = bundledInspect();
const AT = '2026-12-04T12:00:00.000Z';
const obs = (path: string, over: Partial<UiObservation> = {}): UiObservation => ({
  url: `${BASE}${path}`, status: 200, title: path, loadMs: 100, consoleErrors: [], failedRequests: [], overflowX: false, a11y: [],
  elements: [{ selector: 'a#jobs', kind: 'link', name: 'Jobs', href: `${BASE}/jobs`, enabled: true }], ...over,
});
const visit = (path: string, over: Partial<UiObservation> = {}, more: Partial<UiVisit> = {}): UiVisit => ({ observation: obs(path, over), allowedActions: 1, ...more });

describe('an audit slice folded into the UI graph', () => {
  it('visits the root of an empty graph, adds the routes it names, and finds nothing on a clean page', () => {
    const f = foldSlice(target(), [], [visit('/')], AT, inspect);
    expect(f.states.map((s) => [s.id, s.visits, s.depth])).toEqual([['/', 1, 0], ['/jobs', 0, 1]]);
    expect(f).toMatchObject({ visited: 1, discovered: 1, changed: 0, skipped: 0, transitions: [], findings: [] });
  });

  it('keeps the transition an action took, from a known state, and the findings of the page it reached', () => {
    const known = [{ ...rootState('app', AT), visits: 1 }];
    const f = foldSlice(target(), known, [visit('/jobs/17', { consoleErrors: ['boom'] }, { from: '/', action: { verb: 'follow', selector: 'a#job' } })], AT, inspect);
    expect(f.states.find((s) => s.id === '/jobs/:id')).toMatchObject({ visits: 1, depth: 1, via: { from: '/', action: { verb: 'follow', selector: 'a#job' } } });
    expect(f.transitions).toEqual([{ target: 'app', from: '/', to: '/jobs/:id', action: { verb: 'follow', selector: 'a#job' }, at: AT }]);
    expect(f.findings.map((x) => x.check)).toEqual(['console-error']);
    expect(f.findings[0]!.key).toMatch(/^ui-audit:app:console-error:\/jobs\/:id:[0-9a-f]{16}$/);
  });

  it('marks a state changed when its controls change, and counts a visit to another origin as skipped', () => {
    const first = foldSlice(target(), [], [visit('/')], AT, inspect);
    const again = foldSlice(target(), first.states, [
      visit('/', { elements: [{ selector: 'a#new', kind: 'link', name: 'New', href: `${BASE}/new`, enabled: true }] }),
      visit('/', { url: 'https://elsewhere.example.test/' }),
    ], AT, inspect);
    expect(again).toMatchObject({ visited: 1, changed: 1, skipped: 1, discovered: 1 });
    expect(again.states.find((s) => s.id === '/')).toMatchObject({ visits: 2, changedAt: AT });
  });

  it('runs only the target\'s checks, and ignores an action from a state the graph does not hold', () => {
    const f = foldSlice(target({ checks: ['layout'] }), [], [visit('/x', { consoleErrors: ['boom'], overflowX: true }, { from: '/nowhere', action: { verb: 'click', selector: 'b' } })], AT, inspect);
    expect(f.findings.map((x) => x.check)).toEqual(['layout']);
    expect(f.transitions).toEqual([]);
    expect(f.states.find((s) => s.id === '/x')).toMatchObject({ depth: 0 });
  });
});

describe('open findings by state', () => {
  const sig = (key: string, trust: IntakeSignal['trust']): IntakeSignal => ({
    id: key, key, sourceType: 'ui-audit', source: 'app', summary: '', links: [], payload: {}, provenance: { author: 'ui-audit' }, trust,
    priority: 50, hot: false, wait: false, receivedAt: AT, jobIds: [],
  });

  it('counts each pending or approved finding on its state, never a declined one', () => {
    const counts = findingCountsOf('app', [
      sig('ui-audit:app:layout:/jobs/:id:0123456789abcdef', 'pending'),
      sig('ui-audit:app:console-error:/jobs/:id:fedcba9876543210', 'approved'),
      sig('ui-audit:app:layout:/:0123456789abcdef', 'declined'),
      sig('ui-audit:other:layout:/:0123456789abcdef', 'pending'),
    ]);
    expect([...counts]).toEqual([['/jobs/:id', 2]]);
  });
});
