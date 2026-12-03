// Usage attribution (issue #3021 part 2): a job's user, project and tags. A project label wins, then the first project
// rule that matches the job's repository, labels or job source, then its repository; work with none is unattributed.
// The ledger's groups by user, project and tag each sum to the same total as by day.
import { describe, expect, it } from 'vitest';
import { attributionOf, UNATTRIBUTED, USAGE_ATTRIBUTION, type UsageAttributionSettings } from '../../src/domain/usage-attribution.ts';
import { sumTokenUse, tokenRollup, type JobTokenFacts, type TokenLedgerEntry } from '../../src/domain/token-usage.ts';

const settings: UsageAttributionSettings = {
  labels: true,
  projects: [
    { name: 'storefront', repos: ['acme/shop-*'], tags: { team: 'web', cost_center: 'cc-12' }, owner: 'lead@example.com' },
    { name: 'billing', labels: ['area:billing'], sources: ['billing-board'], tags: { team: 'payments' } },
    { name: 'catch-all', repos: ['acme/*'] },
  ],
};

describe('usage attribution', () => {
  it('takes the first project rule that matches the repository, a label or the job source, with its tags', () => {
    expect(attributionOf(settings, { user: 'u1', repo: 'acme/shop-web', labels: [], source: 'github' }))
      .toEqual({ user: 'u1', project: 'storefront', projectFrom: 'rule', tags: { team: 'web', cost_center: 'cc-12' } });
    expect(attributionOf(settings, { user: 'u1', repo: 'acme/shop-web', labels: ['Area:Billing'] }).project).toBe('storefront');
    expect(attributionOf(settings, { user: 'u1', repo: 'acme/api', labels: ['area:billing'] }).project).toBe('billing');
    expect(attributionOf(settings, { user: 'u1', repo: 'other/x', labels: [], source: 'billing-board' }).project).toBe('billing');
    expect(attributionOf(settings, { user: 'u1', repo: 'acme/api', labels: [] }).project).toBe('catch-all');
  });

  it('lets a project label win, and labels set tags over the project\'s', () => {
    const a = attributionOf(settings, { user: 'u1', repo: 'acme/shop-web', labels: ['project:billing', 'team:mobile', 'environment:prod', 'other:x'] });
    expect(a).toEqual({ user: 'u1', project: 'billing', projectFrom: 'label', tags: { team: 'mobile', environment: 'prod' } });
    // A label may name a project no rule names.
    expect(attributionOf(settings, { user: 'u1', labels: ['project:Moonshot'] })).toMatchObject({ project: 'Moonshot', projectFrom: 'label' });
    // Labels off: only the rules.
    expect(attributionOf({ ...settings, labels: false }, { user: 'u1', repo: 'acme/shop-web', labels: ['project:billing', 'team:mobile'] }))
      .toMatchObject({ project: 'storefront', projectFrom: 'rule', tags: { team: 'web' } });
  });

  it('makes a repository in no project its own project, and work with neither unattributed', () => {
    expect(attributionOf(settings, { user: 'u1', repo: 'someone/else', labels: [] })).toEqual({ user: 'u1', project: 'someone/else', projectFrom: 'repo', tags: {} });
    expect(attributionOf(settings, { labels: [] })).toEqual({ user: UNATTRIBUTED, project: UNATTRIBUTED, projectFrom: 'none', tags: {} });
  });

  it('refuses two projects of one name, a reserved name and an unknown tag key', () => {
    expect(USAGE_ATTRIBUTION.safeParse(settings).success).toBe(true);
    expect(USAGE_ATTRIBUTION.safeParse({ labels: true, projects: [{ name: 'a' }, { name: 'A' }] }).success).toBe(false);
    expect(USAGE_ATTRIBUTION.safeParse({ labels: true, projects: [{ name: UNATTRIBUTED }] }).success).toBe(false);
    expect(USAGE_ATTRIBUTION.safeParse({ labels: true, projects: [{ name: 'a', tags: { colour: 'red' } }] }).success).toBe(false);
  });

  it('groups the ledger by user, project and tag; each sums to the total by day, and unattributed work is listed', () => {
    const row = (jobId: string, model: string, last: string): TokenLedgerEntry => ({ jobId, session: `s-${jobId}`, readAt: last, last, model, turns: 1, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 });
    const entries = [row('j1', 'claude-opus-5-5', '2026-12-01T10:00:00.000Z'), row('j2', 'claude-sonnet-5-5', '2026-12-02T10:00:00.000Z'), row('j3', 'gpt-9', '2026-12-02T11:00:00.000Z')];
    const facts: Record<string, JobTokenFacts> = {
      j1: { repo: 'acme/shop-web', user: 'u1', project: 'storefront', tags: { team: 'web' } },
      j2: { repo: 'acme/api', user: 'u1', project: 'billing', tags: { team: 'payments' } },
      j3: {},
    };
    const total = sumTokenUse(entries);
    const sum = (by: 'day' | 'user' | 'project' | 'tag' | 'model') => {
      const g = tokenRollup(entries, by, (id) => facts[id], undefined, undefined, 'team');
      return { keys: g.map((r) => r.key).sort(), usd: g.reduce((s, r) => s + r.cost.equivalentUsd, 0), unpriced: g.reduce((s, r) => s + r.cost.unpricedTokens, 0) };
    };
    for (const by of ['day', 'user', 'project', 'tag', 'model'] as const) expect([by, sum(by).usd, sum(by).unpriced]).toEqual([by, total.cost.equivalentUsd, total.cost.unpricedTokens]);
    expect(sum('project').keys).toEqual([UNATTRIBUTED, 'billing', 'storefront']);
    expect(sum('user').keys).toEqual([UNATTRIBUTED, 'u1']);
    expect(sum('tag').keys).toEqual([UNATTRIBUTED, 'payments', 'web']);
    // Split by project.
    expect(tokenRollup(entries, 'day', (id) => facts[id], 'project').find((r) => r.key === '2026-12-02')?.parts?.map((p) => p.key).sort()).toEqual([UNATTRIBUTED, 'billing']);
  });
});
