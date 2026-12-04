// The UI graph in the database (issue #3232, tenant migration 124): states and transitions of each UI audit target, kept
// across a restart, so the next run resumes the frontier; a target removed takes its graph with it.
import { describe, expect, it } from 'vitest';
import { rootState, type UiState } from '../../src/domain/ui-audit-graph.ts';
import { useTempStore } from './helpers.ts';

const t = useTempStore();

describe('the UI graph in the database', () => {
  it('keeps states and transitions per target, and a reopened store reads them back', () => {
    const url = t.url();
    const store = t.open(url);
    const root = rootState('app', '2026-12-04T00:00:00.000Z');
    const jobs: UiState = { ...root, id: '/jobs', route: '/jobs', depth: 1, visits: 2, lastVisitedAt: '2026-12-04T01:00:00.000Z', fingerprint: 'ab12' };
    store.uiGraph.putStates([root, jobs, { ...rootState('other', 't0') }]);
    store.uiGraph.putStates([{ ...jobs, visits: 3 }]);
    store.uiGraph.putTransition({ target: 'app', from: '/', to: '/jobs', action: { verb: 'follow', selector: 'a#jobs' }, at: '2026-12-04T01:00:00.000Z' });
    store.uiGraph.putTransition({ target: 'app', from: '/', to: '/jobs', action: { verb: 'follow', selector: 'a#jobs' }, at: '2026-12-04T02:00:00.000Z' });
    store.close();

    const again = t.open(url);
    expect(again.uiGraph.states('app').map((s) => [s.id, s.visits])).toEqual([['/', 0], ['/jobs', 3]]);
    expect(again.uiGraph.transitions('app')).toEqual([{ target: 'app', from: '/', to: '/jobs', action: { verb: 'follow', selector: 'a#jobs' }, at: '2026-12-04T02:00:00.000Z' }]);
    expect(again.uiGraph.targets()).toEqual(['app', 'other']);
    again.uiGraph.putDeploy('app', 'f1', '2026-12-04T01:00:00.000Z');
    again.uiGraph.putDeploy('app', 'f2', '2026-12-04T02:00:00.000Z');
    expect(again.uiGraph.deploy('app')).toEqual({ fingerprint: 'f2', seenAt: '2026-12-04T02:00:00.000Z' });
    expect(again.uiGraph.deploy('other')).toBeUndefined();
    again.uiGraph.drop('app');
    expect(again.uiGraph.deploy('app')).toBeUndefined();
    expect(again.uiGraph.states('app')).toEqual([]);
    expect(again.uiGraph.transitions('app')).toEqual([]);
    expect(again.uiGraph.states('other')).toHaveLength(1);
    again.close();
  });
});
