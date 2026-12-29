// @vitest-environment happy-dom
// Issue #2966: an account with no usage limits (an Enterprise plan, issue #2932) has no session or weekly window, so its usage
// source's panel on the Usage page showed nothing. It now shows that account's token ledger: tokens today and over the last 7
// days, and the last 30 days, from GET /api/usage/tokens?by=day&split=account. The label says it counts the hopper's own jobs.
//
// Feature: the token ledger of an account with no usage limits, on the Usage page
//   Scenario: the model sums one account's parts today and over 7 days, and leaves other accounts out
//   Scenario: a source read with no reading and no problem has no usage limits; one with a reading or a problem has
//   Scenario: the source's panel shows the account's ledger and its label in place of "no readings now"
//   Scenario: a source with readings shows its windows and reads no ledger
//   Scenario: the Usage page shows job and supporting calls apart, each caller, and a call of unknown use as unknown (issue #3321)
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TokenRollupRow } from '../../src/domain/token-usage.ts';
import type { UsageReading, UsageSourceReport } from '../../src/domain/usage.ts';

// Browser code, type-checked by ui/tsconfig.json: imported by path.
const LEDGER = '../../ui/src/model/token-ledger.ts';
const USAGE = '../../ui/src/model/usage.ts';

interface TokenSum { tokens: number }
interface LedgerModel { accountLedger(groups: TokenRollupRow[], account: string, days: number, today: string): { today: TokenSum; week: TokenSum; days: { day: string; tokens: number }[] } }
interface UsageModel { noUsageLimits(s: UsageSourceReport, readings: Pick<UsageReading, 'source'>[]): boolean }

const ACCOUNT = 'seat@example.com';
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.parse(`${today}T00:00:00.000Z`) - n * 86_400_000).toISOString().slice(0, 10);
const totals = (input: number) => ({ turns: 1, input, output: 0, cacheRead: 0, cacheWrite: 0 });
const part = (key: string, input: number): TokenRollupRow => ({ key, jobs: 1, ...totals(input) });
const day = (key: string, parts: TokenRollupRow[]): TokenRollupRow =>
  ({ key, jobs: parts.length, ...totals(parts.reduce((n, p) => n + p.input, 0)), parts });

const GROUPS = [
  day(today, [part(ACCOUNT, 1200), part('other@example.com', 9000)]),
  day(daysAgo(3), [part(ACCOUNT, 800)]),
  day(daysAgo(10), [part(ACCOUNT, 5000)]),
];

const unknownOnly = (key: string): TokenRollupRow => ({ ...part(key, 0), turns: 0, unknownCalls: 2 });
const BY_CALL = {
  class: { by: 'class', total: totals(4000), groups: [part('job', 3000), { ...part('supporting', 1000), unknownCalls: 2 }], top: [], waste: [], perMerged: { pullRequests: 0 } },
  caller: { by: 'caller', total: totals(4000), groups: [part('job', 3000), part('room-watcher', 1000), unknownOnly('jev:intake-order')], top: [], waste: [], perMerged: { pullRequests: 0 } },
};

describe('the token ledger of an account with no usage limits (issue #2966)', () => {
  it('sums one account today and over 7 days, and leaves other accounts out', async () => {
    const { accountLedger } = (await import(LEDGER)) as LedgerModel;
    const l = accountLedger(GROUPS, ACCOUNT, 30, today);
    expect(l.today).toEqual({ tokens: 1200 });
    expect(l.week).toEqual({ tokens: 2000 });
    expect(l.days).toHaveLength(30);
    expect(l.days.reduce((n, d) => n + d.tokens, 0)).toBe(7000);
    expect(accountLedger(GROUPS, 'nobody@example.com', 30, today).week).toEqual({ tokens: 0 });
  });

  it('reads a source with no reading and no problem as one with no usage limits', async () => {
    const { noUsageLimits } = (await import(USAGE)) as UsageModel;
    const read = { name: 'claude-usage', refreshedAt: '2026-11-18T10:00:00.000Z' };
    expect(noUsageLimits(read, [])).toBe(true);
    expect(noUsageLimits(read, [{ source: 'claude-usage' }])).toBe(false);
    expect(noUsageLimits({ ...read, problem: 'not read yet' }, [])).toBe(false);
    expect(noUsageLimits({ name: 'claude-usage' }, [])).toBe(false);
  });
});

let calls: string[] = [];
let usage: () => unknown = () => ({});

function fakeDaemon() {
  const routes: Record<string, () => unknown> = {
    '/api/health': () => ({ ok: true, version: '0', router: 'pass-through', fallback: false, executors: ['herdr-claude'], uptimeS: 1 }),
    '/api/queue': () => ({ waiting: [], running: [], operatorLed: [], parked: [], waitingAnswer: [], waitingOn: [], ended: [], locked: [] }),
    '/api/machines': () => ({ machines: [] }), '/api/decisions': () => ({ decisions: [] }), '/api/events': () => ({ events: [] }),
    '/api/webhooks': () => ({ subscriptions: [] }), '/api/webhooks/deliveries': () => ({ deliveries: [] }),
    '/api/questions': () => ({ questions: [] }), '/api/sources': () => ({ sources: [] }), '/api/usage': () => usage(), '/api/accounts': () => ({ accounts: [] }),
    '/api/credential-check': () => ({ strict: false }),
    '/api/usage/tokens': () => ({ by: 'day', total: totals(7000), groups: GROUPS, top: [], waste: [], perMerged: { pullRequests: 0 } }),
  };
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  return vi.fn(async (input: string) => {
    calls.push(String(input));
    const path = String(input).split('?')[0]!;
    // Issue #3321: the job and supporting calls panel reads the ledger by class and by caller.
    const by = /[?&]by=(class|caller)(&|$)/.exec(String(input))?.[1];
    if (path === '/api/usage/tokens' && by) return json(BY_CALL[by as 'class' | 'caller']);
    if (path === '/ui/api/session') return json({ authenticated: true, expiresAt: '2099-01-01T00:00:00.000Z', user: { role: 'viewer', realm: 'local', name: 'login code' }, signIn: { local: true, origin: location.origin, realms: [] } });
    return path in routes ? json(routes[path]!()) : new Response('{"error":"not found"}', { status: 404 });
  });
}

class FakeEventSource {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  addEventListener(): void {}
  close(): void {}
}

const LIMITS = { soft: 0.7, hard: 0.95, softLanes: 1, defaults: { soft: 0.7, hard: 0.95, softLanes: 1 }, set: false };
const SOURCE = { name: 'claude-usage', refreshedAt: new Date().toISOString(), account: { service: 'claude', identity: ACCOUNT, detail: {} } };
let root: Root | undefined;

async function boot(report: unknown, ready: string) {
  calls = [];
  usage = () => report;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  window.location.hash = '#usage';
  localStorage.clear();
  localStorage.setItem('jh_session', 'a'.repeat(64));
  vi.stubGlobal('fetch', fakeDaemon());
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.resetModules();
  const app = '../../ui/src/app/app.tsx';
  const { App } = (await import(app)) as { App: () => ReturnType<typeof createElement> };
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(App)); });
  await vi.waitFor(() => expect(document.querySelector(ready)).not.toBeNull());
}

const text = (slot: string) => document.querySelector(`[data-slot="${slot}"]`)?.textContent;

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('the Usage page of an account with no usage limits (issue #2966)', () => {
  it('shows the account\'s token ledger and says it is the hopper\'s own jobs, in place of no readings', async () => {
    await boot({ readings: [], sources: [SOURCE], limits: LIMITS, machines: [] }, '[data-slot="usage-account-today"]');
    expect(text('usage-account-today')).toBe('1.2k tokens');
    expect(text('usage-account-week')).toBe('2.0k tokens');
    expect(text('usage-account-note')).toBe('No usage limits: the tokens of the hopper\'s own jobs. Work outside the hopper on this account is not counted.');
    expect(document.body.textContent).not.toMatch(/no readings now/);
    expect(calls.find((c) => c.startsWith('/api/usage/tokens') && c.includes('split=account'))).toMatch(/by=day&split=account&since=/);
  });

  it('shows the windows of a source with readings, and reads no ledger', async () => {
    const reading = { source: 'claude-usage', window: 'session', used: 40, limit: 100, unit: '%', readAt: new Date().toISOString() };
    await boot({ readings: [reading], sources: [SOURCE], limits: LIMITS, machines: [] }, '[data-slot="usage-now-value"]');
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(document.querySelector('[data-slot="usage-account-ledger"]')).toBeNull();
    expect(calls.some((c) => c.startsWith('/api/usage/tokens') && c.includes('split=account'))).toBe(false);
  });
});

describe('job and supporting calls on the Usage page (issue #3321)', () => {
  it('shows job calls and supporting calls apart with their share, each caller, and a call of unknown use as unknown', async () => {
    const reading = { source: 'claude-usage', window: 'session', used: 40, limit: 100, unit: '%', readAt: new Date().toISOString() };
    await boot({ readings: [reading], sources: [SOURCE], limits: LIMITS, machines: [] }, '[data-slot="usage-class"]');
    const rows = (slot: string) => [...document.querySelectorAll(`[data-slot="${slot}"]`)].map((e) => e.textContent);
    expect(rows('usage-class')).toEqual(['Job calls: 3.0k tokens · 75% of the tokens', 'Supporting calls: 1.0k tokens · 2 calls with unknown use · 25% of the tokens']);
    expect(rows('usage-caller')).toEqual(['Job agents: 3.0k tokens', 'room-watcher: 1.0k tokens', 'jev:intake-order: unknown · 2 calls with unknown use']);
  });
});
