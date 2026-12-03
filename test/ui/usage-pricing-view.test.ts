// @vitest-environment happy-dom
// Issue #3021 part 3: Prices and billing and Usage projects in Settings, and reconciliation on Usage, rendered in happy-dom
// inside the whole app against a fake of the daemon: an unpriced model gets a price in one click, a past price needs the
// reprice box, an account's mode is saved; the usage projects save; the ledger and the daily report show side by side.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const OPUS = { model: 'claude-opus-5-5', provider: 'anthropic', validFrom: '2000-01-01', input: 4, output: 20, cacheRead: 0.2, cacheWrite5m: 5, cacheWrite1h: 8 };
let pricing: Record<string, unknown> = {};
const ATTRIBUTION = { settings: { projects: [{ name: 'Garden', repos: ['owner/shed'] }], labels: true }, projects: [{ key: 'Garden', jobs: 2, tokens: 3000, configured: true }] };
const RECON = {
  from: '2026-11-02', to: '2026-12-01', accounts: ['ent@example.com'],
  rows: [{ account: 'ent@example.com', date: '2026-12-01', ledgerUsd: 4, reportUsd: 3.5, differenceUsd: 0.5, ledgerTokens: 1_000_000, reportTokens: 1_000_000, costKnown: true, unpricedTokens: 0 }],
  total: { ledgerUsd: 4, reportUsd: 3.5, differenceUsd: 0.5 },
};
const SPEND = { costKnown: true, unpricedTokens: 0, tokens: 1_000_000, jobs: 1 };
const VALUE = {
  months: ['2026-11', '2026-12'],
  accounts: [{ account: 'max@example.com', month: '2026-12', mode: 'subscription', equivalentUsd: 8, billedUsd: 0, ...SPEND, seatFeeUsd: 200, seatValue: 0.04, mergedPullRequests: 2, perMergedPullRequest: { equivalentUsd: 4, billedUsd: 0 } }],
  modes: [{ mode: 'subscription', month: '2026-12', equivalentUsd: 8, billedUsd: 0, ...SPEND, seats: 1, perSeatUsd: 8, seatFeesUsd: 200, seatValue: 0.04, mergedPullRequests: 2, perMergedPullRequest: { equivalentUsd: 4, billedUsd: 0 } }],
};
let calls: { method: string; path: string; body?: unknown }[] = [];

function fakeDaemon() {
  const routes: Record<string, () => unknown> = {
    '/api/health': () => ({ ok: true, version: '0', router: 'pass-through', fallback: false, executors: [], uptimeS: 1 }),
    '/api/queue': () => ({ waiting: [], running: [], operatorLed: [], parked: [], waitingAnswer: [], waitingOn: [], ended: [], locked: [] }),
    '/api/machines': () => ({ machines: [] }), '/api/decisions': () => ({ decisions: [] }), '/api/events': () => ({ events: [] }),
    '/api/webhooks': () => ({ subscriptions: [] }), '/api/webhooks/deliveries': () => ({ deliveries: [] }),
    '/api/questions': () => ({ questions: [] }), '/api/sources': () => ({ sources: [] }), '/api/accounts': () => ({ accounts: [] }),
    '/api/usage': () => ({ readings: [], sources: [{ name: 'claude-analytics', informational: true, refreshedAt: new Date().toISOString() }], limits: { soft: 0.7, hard: 0.95, softLanes: 1, defaults: { soft: 0.7, hard: 0.95, softLanes: 1 }, set: false }, machines: [] }),
    '/api/claude-analytics-key': () => ({ set: true, last4: 'abcd' }), '/api/usage/daily': () => ({ days: 30, from: '2026-11-02', to: '2026-12-01', daily: [] }),
    '/api/usage/pricing': () => pricing, '/api/usage/attribution': () => ATTRIBUTION, '/api/usage/reconciliation': () => RECON, '/api/usage/value': () => VALUE,
  };
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  return vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input).split('?')[0]!;
    const body = init.body ? JSON.parse(String(init.body)) as unknown : undefined;
    calls.push({ method: init.method ?? 'GET', path, ...(body !== undefined ? { body } : {}) });
    if (path === '/ui/api/session') return json({ authenticated: true, expiresAt: '2099-01-01T00:00:00.000Z', user: { role: 'admin', realm: 'local', name: 'login code' }, signIn: { local: true, origin: location.origin, realms: [] } });
    if (init.method === 'POST' && path === '/ui/api/usage/pricing') return json(pricing);
    if (init.method === 'POST' && path === '/ui/api/usage/attribution') return json(ATTRIBUTION);
    return path in routes ? json(routes[path]!()) : new Response('{"error":"not found"}', { status: 404 });
  });
}

class FakeEventSource {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  addEventListener(): void {}
  close(): void {}
}

let root: Root | undefined;

async function boot(hash: string, ready: string) {
  calls = [];
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  window.location.hash = hash;
  localStorage.clear();
  localStorage.setItem('jh_session', 'a'.repeat(64));
  vi.stubGlobal('fetch', fakeDaemon());
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.resetModules();
  const app = '../../ui/src/app/app.tsx'; // browser code, type-checked by ui/tsconfig.json: imported by path
  const { App } = (await import(app)) as { App: () => ReturnType<typeof createElement> };
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(App)); });
  await vi.waitFor(() => expect(document.querySelector(ready)).not.toBeNull());
}

const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`);
const buttonOf = (scope: string, label: string) => [...document.querySelectorAll<HTMLButtonElement>(`[data-slot="${scope}"] button`)].find((b) => b.textContent === label)!;
const posts = () => calls.filter((c) => c.method === 'POST');

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('Prices and billing in Settings (issue #3021 part 3)', () => {
  it('gives an unpriced model a price in one click, needs the reprice box, then saves it', async () => {
    pricing = { own: [], shipped: [OPUS], accounts: [{ account: 'ent@example.com', mode: 'usage-based', from: 'detected' }], unpriced: [{ model: 'claude-opus-6', tokens: 2_000_000, jobs: 3 }] };
    await boot('#settings/usage-pricing', '[data-slot="usage-pricing"]');
    expect(slot('usage-pricing-unpriced')?.textContent).toMatch(/claude-opus-6.*2\.0M unpriced tokens · 3 jobs/);
    await act(async () => { buttonOf('usage-pricing-unpriced', 'Add a price').click(); });
    const prices = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Your prices"]')!;
    expect(JSON.parse(prices.value)).toEqual([{ ...OPUS, model: 'claude-opus-6' }]);
    // The price is from the first day kept: it reprices kept spend, so Save waits for the box.
    const save = buttonOf('usage-pricing', 'Save');
    expect(save.disabled).toBe(true);
    const box = slot('usage-pricing-reprice')!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => { box.click(); });
    expect(save.disabled).toBe(false);
    await act(async () => { save.click(); });
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ method: 'POST', path: '/ui/api/usage/pricing', body: { prices: [{ ...OPUS, model: 'claude-opus-6' }], reprice: true } });
  });

  it('saves an account\'s billing mode', async () => {
    pricing = { own: [], shipped: [OPUS], accounts: [{ account: 'key@example.com', mode: 'subscription', from: 'default' }], unpriced: [] };
    await boot('#settings/usage-pricing', '[data-slot="usage-pricing-account"]');
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Billing mode of key@example.com"]')!;
    await act(async () => { select.value = 'api-key'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { buttonOf('usage-pricing', 'Save').click(); });
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({ accounts: [{ account: 'key@example.com', mode: 'api-key' }] });
  });
});

describe('Usage projects in Settings (issue #3021 part 3)', () => {
  it('lists the projects with spend and saves the labels switch', async () => {
    await boot('#settings/usage-projects', '[data-slot="usage-projects"]');
    expect(slot('usage-projects-spend')?.textContent).toMatch(/Garden: 3\.0k tokens · 2 jobs/);
    const toggle = document.querySelector<HTMLButtonElement>('[aria-label="Item labels count"]')!;
    await act(async () => { toggle.click(); });
    await act(async () => { buttonOf('usage-projects', 'Save').click(); });
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ method: 'POST', path: '/ui/api/usage/attribution', body: { labels: false } });
  });
});

describe('Reconciliation on Usage (issue #3021 part 3)', () => {
  it('shows the ledger, the report and the difference of each day', async () => {
    await boot('#usage', '[data-slot="usage-reconciliation-row"]');
    expect(slot('usage-reconciliation-line')?.textContent).toBe('Ledger $4.00, daily report $3.50: the ledger is $0.50 above the report from 2026-11-02 to 2026-12-01.');
    expect(slot('usage-reconciliation-row')?.textContent).toBe('2026-12-01ent@example.com$4.00$3.50$0.50');
  });
});

describe('Value metrics on Usage (issue #3021 part 4)', () => {
  it('shows each mode of the newest month and each account with its seat value', async () => {
    await boot('#usage', '[data-slot="usage-value-row"]');
    expect(slot('usage-value-mode')?.textContent).toBe('2026-12 · Subscription: $8.00 list-price equivalent, not billed per token · 1 seat, $8.00 equivalent per seat · seat value 0.04× of $200.00 in seat fees · $4.00 equivalent per merged pull request (2).');
    expect(slot('usage-value-row')?.textContent).toBe('2026-12max@example.comsubscription$8.00seat $200.000.04×$4.00 equivalent · 2 merged');
    expect(slot('usage-value')?.textContent).not.toMatch(/billed per merged|\$8\.00 billed/);
  });
});
