// The UI findings of the UI audit loop (issue #3232, design.md "UI audit loop"): what one visit shows, each with a stable key,
// and each a pending Signal with no secret, query string or machine detail in it.
import { describe, expect, it } from 'vitest';
import { findingsOf as findingsWith, uiFindingSignalOf, type FindingContext, type UiFinding } from '../../src/domain/ui-audit-findings.ts';
import { rootState, type UiObservation, type UiState } from '../../src/domain/ui-audit-graph.ts';
import { UI_AUDIT_CHECKS } from '../../src/domain/ui-audit-settings.ts';
import { bundledInspect } from '../support/ui-checks.ts';

const BASE = 'https://app.example.test';
const state: UiState = { ...rootState('app', 't0'), id: '/jobs/:id', route: '/jobs/:id', depth: 1, visits: 3, via: { from: '/jobs', action: { verb: 'follow', selector: 'a#job' } } };
const clean: UiObservation = {
  url: `${BASE}/jobs/17`, status: 200, title: 'Job', loadMs: 200, consoleErrors: [], failedRequests: [], overflowX: false, a11y: [],
  elements: [{ selector: 'a#back', kind: 'link', name: 'Back', href: `${BASE}/jobs`, enabled: true }],
};
const ctx = { target: 'app', checks: UI_AUDIT_CHECKS, slowMs: 3000, allowedActions: 1 };
const inspect = bundledInspect();
/** The findings of the bundled checks (issue #3294 part 5: each a `ui-check` plugin). */
const findingsOf = (st: UiState, o: UiObservation, c: FindingContext): UiFinding[] => findingsWith(st, o, c, inspect).findings;
const kinds = (fs: UiFinding[]): string[] => fs.map((f) => f.check);

describe('findings of a visit', () => {
  it('a clean visit finds nothing', () => {
    expect(findingsOf(state, clean, ctx)).toEqual([]);
  });

  it('finds console errors, failed requests, a role it lacks, layout, slow states and nameless controls', () => {
    const fs = findingsOf(state, {
      ...clean, loadMs: 9000, overflowX: true,
      consoleErrors: ['TypeError: x is undefined at https://app.example.test/assets/index-3f2a.js?v=8:12:7'],
      failedRequests: [{ url: `${BASE}/api/jobs/17?token=abcdefabcdefabcdefabcdefabcdef12`, status: 500 }, { url: `${BASE}/api/admin`, status: 403 }],
      a11y: [{ selector: 'img.logo', rule: 'image-alt' }],
      elements: [...clean.elements, { selector: 'button.icon', kind: 'button', name: '', enabled: true }],
    }, ctx);
    expect(kinds(fs).sort()).toEqual(['accessibility', 'accessibility', 'console-error', 'failed-request', 'layout', 'needs-role', 'slow-state']);
    const text = JSON.stringify(fs);
    expect(text).not.toContain('token=');
    expect(text).not.toContain('abcdefabcdefabcdef');
    expect(text).not.toContain('?v=8');
  });

  it('a link to a missing page is a broken link on the page that holds it; a page with nothing to do is a dead end', () => {
    expect(findingsOf(state, { ...clean, status: 404 }, ctx)).toMatchObject([{ check: 'broken-link', stateId: '/jobs', route: '/jobs' }]);
    expect(kinds(findingsOf(state, clean, { ...ctx, allowedActions: 0 }))).toEqual(['dead-end']);
  });

  it('a control never enabled over three visits is a constraint found', () => {
    expect(kinds(findingsOf({ ...state, neverEnabled: ['button#save'] }, clean, ctx))).toEqual(['never-enabled']);
    expect(findingsOf({ ...state, visits: 2, neverEnabled: ['button#save'] }, clean, ctx)).toEqual([]);
  });

  it('runs only the checks the target names', () => {
    expect(findingsOf(state, { ...clean, overflowX: true, loadMs: 9000 }, { ...ctx, checks: ['layout'] }).map((f) => f.check)).toEqual(['layout']);
  });

  it('keys a finding by what it is, not by when or how it was worded with numbers', () => {
    const one = findingsOf(state, { ...clean, consoleErrors: ['Error: job 17 failed after 230 ms'] }, ctx)[0]!;
    const two = findingsOf(state, { ...clean, consoleErrors: ['Error: job 18 failed after 410 ms'] }, ctx)[0]!;
    expect(one.key).toBe(two.key);
    expect(one.key).toMatch(/^ui-audit:app:console-error:\/jobs\/:id:[0-9a-f]{16}$/);
  });
});

describe('findings of the UI check plugins (issue #3294 part 5)', () => {
  it('keys a check of the admin\'s by its instance, puts an onFrom hit on the state it came from, and passes problems on', () => {
    const r = findingsWith(state, clean, { ...ctx, checks: ['title', 'gone'] }, (_v, names) => ({
      hits: [{ check: names[0]!, detail: 'see me@example.test', onFrom: true }], problems: ['check gone is no UI check of the plugins config'],
    }));
    expect(r.findings).toMatchObject([{ check: 'title', stateId: '/jobs', route: '/jobs', detail: 'see <email>' }]);
    expect(r.findings[0]!.key).toMatch(/^ui-audit:app:title:\/jobs:[0-9a-f]{16}$/);
    expect(r.problems).toEqual(['check gone is no UI check of the plugins config']);
    const root = findingsWith({ ...state, via: undefined }, clean, ctx, () => ({ hits: [{ check: 'x', detail: 'y', onFrom: true }], problems: [] }));
    expect(root.findings).toEqual([]);
  });

  it('asks no check when the target names none', () => {
    expect(findingsWith(state, clean, { ...ctx, checks: [] }, () => { throw new Error('asked'); })).toEqual({ findings: [], problems: [] });
  });
});

describe('a finding as a Signal', () => {
  it('is a pending Signal of the ui-audit source, keyed by the finding, linked to the target and its route', () => {
    const f = findingsOf(state, { ...clean, overflowX: true }, ctx)[0]!;
    expect(uiFindingSignalOf(f, BASE)).toEqual({
      key: f.key, sourceType: 'ui-audit', source: 'app', summary: 'UI audit: layout on /jobs/:id', url: `${BASE}/jobs/:id`,
      links: [{ kind: 'service', ref: 'ui:app' }],
      payload: { labels: ['ui-audit', 'ui-audit:layout'], text: expect.stringContaining('Path: follow a#job from /jobs') },
      provenance: { author: 'ui-audit' }, trust: 'pending', priority: 50, hot: false, wait: false,
    });
  });
});
