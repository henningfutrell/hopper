// Issue #3232 part 4, through the real daemon, its HTTP server and Postgres; GitHub is a fake on loopback
// (test/support/fake-forges.ts), written through the person's own connected account.
//
// Feature: an approved UI finding is written as an issue, once
//   Scenario: a `ui-audit` source lists a finding an audit slice's report kept as a request card
//     When a person approves it
//     Then one issue is filed on the source's repository, with the hopper label, assigned to the connected account
//     And its body holds the finding and a System line only, and ui_audit.finding_written is in the log
//   Scenario: an issue that already holds the finding's marker is the finding's
//     When the same finding is approved again
//     Then no second issue is filed
//   Scenario: a decline writes nothing
import { afterEach, describe, expect, it } from 'vitest';
import type { IntakeOutcome } from '../../src/domain/intake.ts';
import { ADMIN_ID } from '../../src/domain/types.ts';
import { createFakeGitHub } from '../support/fake-forges.ts';
import { connectGitHub } from '../support/github-account.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) await c();
});

const BASE = 'https://shop.example.test';
const page = (path: string, over: Record<string, unknown> = {}) => ({
  url: `${BASE}${path}`, status: 200, title: 'Shop', loadMs: 120, consoleErrors: [], failedRequests: [], overflowX: false, a11y: [],
  elements: [{ selector: 'a#cart', kind: 'link', name: 'Cart', href: `${BASE}/cart`, enabled: true }], ...over,
});
const REPORT = {
  target: 'shop',
  visits: [
    { observation: page('/'), allowedActions: 1 },
    { observation: page('/cart', { consoleErrors: ['TypeError: total is undefined'], overflowX: true }), allowedActions: 1, from: '/', action: { verb: 'follow', selector: 'a#cart' } },
  ],
};

async function boot() {
  const github = await createFakeGitHub({ clientId: 'gh-client-id' });
  cleanups.push(() => github.close());
  github.tokens.set('test-account-token', 'owner');
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const jobSources = [{ name: 'ui-findings', plugin: 'ui-audit', options: { repo: 'octo/shop', pollSeconds: 3600 } }];
  const a = await startTestApp({
    dbPath: db.dbPath, plugins: { machines: lanes(1), jobSources },
    env: { HOPPER_GITHUB_URL: github.url, HOPPER_GITHUB_CLIENT_ID: 'gh-client-id', HOPPER_GITHUB_APP_SLUG: 'hopper-test' },
  });
  apps.push(a);
  connectGitHub(a, ['octo/shop']);
  const token = await a.login();
  expect((await a.ui('/ui/api/ui-audit', { targets: [{ name: 'shop', baseUrl: BASE, advisors: [] }] }, { token })).status).toBe(200);
  expect((await a.ui('/ui/api/ui-audit/slices', REPORT, { token })).status).toBe(200);
  await a.sync();
  return { a, github, token };
}

const cards = async (a: TestApp) => (await a.api<{ sources: { name: string; detail: { intake?: IntakeOutcome[] } }[] }>('GET', '/api/sources')).body.sources.find((s) => s.name === 'ui-findings')!.detail.intake ?? [];
const act = (a: TestApp, token: string, kind: 'approve' | 'decline', card: IntakeOutcome) =>
  a.ui<{ done: string[]; failed: Record<string, string> }>('/ui/api/sources/ui-findings/intake', { kind, keys: [card.key], hash: card.request!.hash }, { token });

describe('UI findings written as issues (issue #3232 part 4)', () => {
  it('writes an approved finding as one issue with the hopper label, assigned to the connected account', async () => {
    const { a, github, token } = await boot();
    const list = await cards(a);
    expect(list.map((c) => [c.group, c.repo])).toEqual([['request', 'octo/shop'], ['request', 'octo/shop']]);
    const card = list.find((c) => c.key.includes(':console-error:'))!;
    expect((await act(a, token, 'approve', card)).body).toEqual({ done: [card.key], failed: {} });

    const filed = github.issues.filter((i) => i.repo === 'octo/shop');
    expect(filed).toEqual([expect.objectContaining({ title: 'UI audit: console-error on /cart', author: 'owner', labels: ['hopper', 'ui-audit'], assignees: ['owner'] })]);
    expect(filed[0]!.body).toContain('Found: TypeError: total is undefined');
    expect(filed[0]!.body).toContain('### System\n\nUI audit target: shop\n');
    expect(filed[0]!.body).not.toContain('shop.example.test');
    const store = a.user(ADMIN_ID).store;
    expect(store.signals.byKey(card.key)).toMatchObject({ trust: 'approved' });
    expect(store.events.recent(100, ['ui_audit.finding_written']).map((e) => e.data)).toEqual([
      { source: 'ui-findings', key: card.key, repo: 'octo/shop', number: 1, url: `${github.url}/octo/shop/issues/1`, existing: false },
    ]);
    await a.sync();
    expect((await cards(a)).map((c) => c.key)).not.toContain(card.key);
  });

  it('files no second issue for a finding an issue already holds', async () => {
    const { a, github, token } = await boot();
    const card = (await cards(a)).find((c) => c.key.includes(':console-error:'))!;
    await act(a, token, 'approve', card);
    a.user(ADMIN_ID).store.signals.setTrust(card.key, 'pending');
    expect((await act(a, token, 'approve', card)).body).toEqual({ done: [card.key], failed: {} });
    expect(github.issues.filter((i) => i.repo === 'octo/shop')).toHaveLength(1);
    expect(a.user(ADMIN_ID).store.events.recent(100, ['ui_audit.finding_written']).map((e) => e.data.existing)).toEqual([true, false]);
  });

  it('writes nothing for a declined finding', async () => {
    const { a, github, token } = await boot();
    const card = (await cards(a))[0]!;
    expect((await act(a, token, 'decline', card)).body).toEqual({ done: [card.key], failed: {} });
    expect(github.issues).toEqual([]);
    expect(a.user(ADMIN_ID).store.signals.byKey(card.key)).toMatchObject({ trust: 'declined' });
  });
});
