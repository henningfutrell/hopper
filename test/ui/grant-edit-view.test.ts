// @vitest-environment happy-dom
// Users & access → API tokens, Edit on a live grant (issue #3312), rendered in happy-dom inside the whole app against a
// fake of the daemon's HTTP surface: Edit opens the mint form's fields filled with the grant's values; Save sends
// `update` with only what changed, and no token is shown. The admin's knobs turn edits off, or on for API tokens too.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const BOT = { id: 'fedcba9876543210', label: 'grok-bot', role: 'operator', box: false, scopes: ['*:read'], createdAt: '2026-10-11T10:00:00Z', endsAt: '2026-11-10T10:00:00Z', idleEndsAt: '2026-11-10T10:00:00Z' };
const REGISTRY = {
  sections: [{ id: 'jobs', title: 'Jobs', description: '', permissions: [{ scope: 'jobs:read', description: 'read jobs', routes: [], role: 'viewer', box: false }, { scope: 'jobs:cancel', description: 'cancel jobs', routes: [], role: 'operator', box: false }] }],
  presets: [{ id: 'read-only', label: 'Read only', description: '', scopes: ['*:read'], box: false }],
};

interface Call { path: string; method: string; body?: Record<string, unknown> }

function fakeDaemon(on = true) {
  const calls: Call[] = [];
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  let grantEdits = { on, apiTokens: false, fields: ['scopes', 'role', 'box', 'limits'] };
  let grant: Record<string, unknown> = BOT;
  const routes: Record<string, unknown> = {
    '/api/health': { ok: true, version: '0', router: 'pass-through', fallback: false, executors: [], uptimeS: 1 },
    '/api/queue': { waiting: [], running: [], operatorLed: [], parked: [], waitingAnswer: [], ended: [], locked: [] },
    '/api/machines': { machines: [] }, '/api/decisions': { decisions: [] }, '/api/events': { events: [] },
    '/api/webhooks': { subscriptions: [] }, '/api/webhooks/deliveries': { deliveries: [] }, '/api/questions': { questions: [] },
    '/api/sources': { sources: [] }, '/api/usage': { readings: [], sources: [], limits: { soft: 0.7, hard: 0.95 }, machines: [] }, '/api/accounts': { accounts: [] },
    '/api/scopes': REGISTRY,
  };
  const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input).split('?')[0]!;
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ path, method: init.method ?? 'GET', ...(body ? { body } : {}) });
    if (path === '/ui/api/session') return json(200, { authenticated: true, expiresAt: '2099-01-01T00:00:00.000Z', user: { role: 'admin', realm: 'github', name: 'alice', instanceAdmin: true }, signIn: { local: true, origin: location.origin, realms: [] } });
    if (path === '/api/api-tokens') return json(200, { grants: [grant], tokens: [], scopes: ['jobs:read', 'jobs:cancel'], settings: { tokenMinutes: 10, min: 5, max: 15, grantEdits } });
    if (path === '/ui/api/api-tokens' && body?.action === 'update') {
      grant = { ...grant, ...(body.role ? { role: body.role } : {}) };
      return json(200, grant);
    }
    if (path === '/ui/api/api-tokens/settings') {
      grantEdits = { ...grantEdits, ...(body!.grantEdits as object) };
      return json(200, { tokenMinutes: 10, min: 5, max: 15, grantEdits });
    }
    if (path in routes) return json(200, routes[path]);
    return json(404, { error: 'not found' });
  });
  return { fetch, calls };
}

class FakeEventSource {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  addEventListener(): void {}
  close(): void {}
}

let root: Root | undefined;

const row = (label: string): HTMLElement | null => [...document.querySelectorAll('li')].find((l) => l.textContent?.startsWith(label)) as HTMLElement | undefined ?? null;
const button = (el: Element, text: string): HTMLButtonElement | undefined => [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const type = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const choose = (select: HTMLSelectElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
};

async function boot(on = true) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  window.location.hash = '#users-access/api-tokens';
  localStorage.clear();
  localStorage.setItem('jh_session', 'a'.repeat(64));
  const daemon = fakeDaemon(on);
  vi.stubGlobal('fetch', daemon.fetch);
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.resetModules();
  const app = '../../ui/src/app/app.tsx'; // browser code, type-checked by ui/tsconfig.json: imported by path
  const { App } = (await import(app)) as { App: () => ReturnType<typeof createElement> };
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(App)); });
  await vi.waitFor(() => expect(row('grok-bot')).not.toBeNull());
  return daemon;
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('API tokens: Edit a grant (issue #3312)', () => {
  it('Edit opens the grant\'s values; Save sends only what changed, and shows no token', async () => {
    const daemon = await boot();
    await act(async () => { button(row('grok-bot')!, 'Edit')!.click(); });
    const form = document.querySelector('form[aria-label="Edit grok-bot"]') as HTMLFormElement;
    expect(form).not.toBeNull();
    expect((form.querySelector('select') as HTMLSelectElement).value).toBe('operator');
    expect(button(form, 'Save')!.disabled).toBe(true);
    await act(async () => { choose(form.querySelector('select')!, 'viewer'); });
    await act(async () => { type(form.querySelector('input[name="edit-limit-repos"]')!, 'acme/app'); });
    await act(async () => { form.requestSubmit(); });
    await vi.waitFor(() => expect(daemon.calls.find((c) => c.body?.action === 'update')).toMatchObject({
      path: '/ui/api/api-tokens', body: { action: 'update', id: BOT.id, role: 'viewer', limits: { repos: ['acme/app'], sources: [] } },
    }));
    expect(daemon.calls.find((c) => c.body?.action === 'update')!.body).not.toHaveProperty('scopes');
    await vi.waitFor(() => expect(document.querySelector('form[aria-label="Edit grok-bot"]')).toBeNull());
    expect(document.body.textContent).not.toContain('hopper_rt_');
  });

  it('the admin allows API tokens to edit grants; with edits off, no grant has Edit', async () => {
    const daemon = await boot();
    await act(async () => { (document.querySelector('input[name="grant-edits-api"]') as HTMLInputElement).click(); });
    await vi.waitFor(() => expect(daemon.calls.find((c) => c.path === '/ui/api/api-tokens/settings')).toMatchObject({
      body: { grantEdits: { on: true, apiTokens: true, fields: ['scopes', 'role', 'box', 'limits'] } },
    }));
    act(() => root?.unmount());
    vi.unstubAllGlobals();
    await boot(false);
    expect(button(row('grok-bot')!, 'Edit')).toBeUndefined();
    expect(button(row('grok-bot')!, 'Revoke')).toBeDefined();
  });
});
