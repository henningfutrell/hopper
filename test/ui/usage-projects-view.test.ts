// @vitest-environment happy-dom
// Issue #3021 part 3: Usage projects in Settings, rendered in happy-dom
// inside the whole app against a fake of the daemon: the projects list their tokens, and a save sends what changed.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ATTRIBUTION = { settings: { projects: [{ name: 'Garden', repos: ['owner/shed'] }], labels: true }, projects: [{ key: 'Garden', jobs: 2, tokens: 3000, configured: true }] };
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
    '/api/usage/attribution': () => ATTRIBUTION,
  };
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  return vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input).split('?')[0]!;
    const body = init.body ? JSON.parse(String(init.body)) as unknown : undefined;
    calls.push({ method: init.method ?? 'GET', path, ...(body !== undefined ? { body } : {}) });
    if (path === '/ui/api/session') return json({ authenticated: true, expiresAt: '2099-01-01T00:00:00.000Z', user: { role: 'admin', realm: 'local', name: 'login code' }, signIn: { local: true, origin: location.origin, realms: [] } });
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

describe('Usage projects in Settings (issue #3021 part 3)', () => {
  it('lists the projects with their tokens and saves the labels switch', async () => {
    await boot('#settings/usage-projects', '[data-slot="usage-projects"]');
    expect(slot('usage-projects-spend')?.textContent).toMatch(/Garden: 3\.0k tokens · 2 jobs/);
    const toggle = document.querySelector<HTMLButtonElement>('[aria-label="Item labels count"]')!;
    await act(async () => { toggle.click(); });
    await act(async () => { buttonOf('usage-projects', 'Save').click(); });
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ method: 'POST', path: '/ui/api/usage/attribution', body: { labels: false } });
  });
});

