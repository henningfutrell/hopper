// @vitest-environment happy-dom
// Issue #3176 part 20: Settings → Security controls, rendered in happy-dom inside the whole app against a fake of the
// daemon's HTTP surface. Every control shows off by default; a switch and a scope line save the whole setting; the MCP
// registry saves its servers and lists, accepts a pin candidate, refuses to accept a tool in conflict, and sets a server's
// header secret without showing it back.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MCP_PRESETS } from '../../src/domain/mcp-presets.ts';
import { effectiveSecurityControls, NO_SECURITY_CONTROLS } from '../../src/domain/security-controls.ts';

const HASH_A = 'a'.repeat(64), HASH_B = 'b'.repeat(64);
const REGISTRY = { servers: { docs: { type: 'http', url: 'https://mcp.example.com/', headers: ['authorization'] } }, all: ['docs'], orgs: {}, repos: {}, machines: {} };
const REFRESH = {
  server: 'docs', repo: 'octo/tools', on: true, template: 'writer', command: 'spannercg sync', scip: [], env: { K: { file: 'WRITER' } }, timeoutSeconds: 1800, savedBy: 'alice', savedAt: '2026-12-22T09:00:00.000Z',
  landing: { commit: 'b'.repeat(40), at: '2026-12-22T10:00:00.000Z' }, indexed: { commit: 'a'.repeat(40), at: '2026-12-22T09:30:00.000Z' }, stale: true,
  lastRun: { id: 'r1', outcome: 'failed', exit: 1, endedAt: '2026-12-22T10:00:00.000Z' },
};
const REGISTRY_VIEW = { refreshes: [REFRESH], registry: REGISTRY, allowed: { servers: ['docs'], from: 'all' }, secrets: { docs: { authorization: { set: false } } }, presets: MCP_PRESETS, health: { settings: { everyMinutes: 15, onFailing: 'leave-out' }, checks: [{ server: 'docs', state: 'failing', why: 'fetch failed', at: '2026-12-22T10:00:00.000Z', since: '2026-12-22T10:00:00.000Z' }] } };
const CANDIDATES = { candidates: [
  { server: 'docs', tool: 'search', hashes: [{ hash: HASH_A, jobs: 2, firstAt: '2026-12-04T09:00:00.000Z' }] },
  { server: 'docs', tool: 'fetch', hashes: [{ hash: HASH_A, jobs: 1, firstAt: '2026-12-04T09:00:00.000Z' }, { hash: HASH_B, jobs: 1, firstAt: '2026-12-04T09:10:00.000Z' }] },
] };

const ROUTES: Record<string, unknown> = {
  '/api/health': { ok: true, version: '0', router: 'pass-through', fallback: false, executors: [], uptimeS: 1 },
  '/api/queue': { waiting: [], running: [], operatorLed: [], parked: [], waitingAnswer: [], ended: [], locked: [] },
  '/api/machines': { machines: [] }, '/api/decisions': { decisions: [] }, '/api/events': { events: [] },
  '/api/webhooks': { subscriptions: [] }, '/api/webhooks/deliveries': { deliveries: [] }, '/api/questions': { questions: [] },
  '/api/sources': { sources: [] }, '/api/usage': { readings: [], sources: [], limits: { soft: 0.7, hard: 0.95 }, machines: [] }, '/api/accounts': { accounts: [] },
};

interface Call { path: string; method: string; body?: Record<string, unknown> }

function fakeDaemon() {
  const calls: Call[] = [];
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input).split('?')[0]!;
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ path, method: init.method ?? 'GET', ...(body ? { body } : {}) });
    if (path === '/ui/api/session') return json(200, { authenticated: true, expiresAt: '2099-01-01T00:00:00.000Z', user: { role: 'admin', realm: 'github', name: 'alice', instanceAdmin: true }, signIn: { local: true, origin: location.origin, realms: [] } });
    if (path === '/api/security-controls') return json(200, { controls: NO_SECURITY_CONTROLS, effective: effectiveSecurityControls(NO_SECURITY_CONTROLS, {}) });
    if (path === '/ui/api/security-controls') return json(200, { controls: body, effective: effectiveSecurityControls(body as never, {}) });
    if (path === '/api/mcp-registry') return json(200, REGISTRY_VIEW);
    if (path === '/ui/api/mcp-registry/check') return json(200, { ...REGISTRY_VIEW.health, checks: [{ server: 'docs', state: 'reachable', tools: ['search'], at: '2026-12-22T10:01:00.000Z', since: '2026-12-22T10:01:00.000Z' }] });
    if (path === '/ui/api/mcp-registry/health') return json(200, { ...REGISTRY_VIEW.health, settings: body });
    if (path === '/ui/api/mcp-registry') return json(200, { ...REGISTRY_VIEW, registry: body });
    if (path === '/api/mcp-registry/pin-candidates') return json(200, CANDIDATES);
    if (path === '/ui/api/mcp-registry/pins') return json(200, { accepted: ['search'], registry: REGISTRY, candidates: [CANDIDATES.candidates[1]] });
    if (path === '/ui/api/mcp-registry/secrets') return json(200, { secrets: { docs: { authorization: { set: true, setBy: 'alice', setAt: '2026-12-04T10:00:00.000Z', last4: 'wxyz' } } } });
    if (path.startsWith('/ui/api/')) return json(200, { jobs: [] });
    return json(200, ROUTES[path] ?? {});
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

async function boot() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  window.location.hash = '#settings/security-controls';
  localStorage.clear();
  localStorage.setItem('jh_session', 'a'.repeat(64));
  const daemon = fakeDaemon();
  vi.stubGlobal('fetch', daemon.fetch);
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.resetModules();
  const app = '../../ui/src/app/app.tsx'; // browser code, type-checked by ui/tsconfig.json: imported by path
  const { App } = (await import(app)) as { App: () => ReturnType<typeof createElement> };
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(App)); });
  return daemon;
}

const button = (in_: ParentNode, text: string): HTMLButtonElement | undefined => [...in_.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const posted = (daemon: ReturnType<typeof fakeDaemon>, path: string) => daemon.calls.filter((c) => c.path === path && c.method === 'POST');
const type = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('Settings → Security controls (issue #3176 part 20)', () => {
  it('shows every control off, and saves a switch and a scope line as the whole setting', async () => {
    const daemon = await boot();
    await vi.waitFor(() => expect(document.querySelector('[data-slot="security-controls"]')).not.toBeNull());
    expect(document.querySelector('[data-slot="security-controls-summary"]')!.textContent).toContain('Every control is off');
    const fencing = document.querySelector('[data-control="fencing"] [role="switch"]') as HTMLButtonElement;
    expect(fencing.getAttribute('aria-checked')).toBe('false');
    await act(async () => { fencing.click(); });
    await type(document.querySelector('[aria-label="Security control scopes"]') as HTMLTextAreaElement, 'repo Octo/Tools on:mcpRegistry off:fencing');
    await act(async () => { button(document.querySelector('[data-slot="security-controls"]')!, 'Save')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/security-controls').at(-1)?.body).toEqual({
      all: { fencing: true }, orgs: {}, repos: { 'octo/tools': { mcpRegistry: true, fencing: false } }, machines: {},
    }));
    await vi.waitFor(() => expect(document.querySelector('[data-slot="security-controls-summary"]')!.textContent).toContain('On for all the work: tool-less fencing'));
  });

  it('names a scope line it cannot read, and does not save', async () => {
    const daemon = await boot();
    await vi.waitFor(() => expect(document.querySelector('[data-slot="security-controls"]')).not.toBeNull());
    await type(document.querySelector('[aria-label="Security control scopes"]') as HTMLTextAreaElement, 'org octo on:shields');
    expect(document.querySelector('[data-slot="security-controls"] [role="alert"]')!.textContent).toContain('"on:shields" is not');
    expect(button(document.querySelector('[data-slot="security-controls"]')!, 'Save')!.disabled).toBe(true);
    expect(posted(daemon, '/ui/api/security-controls')).toEqual([]);
  });

  it('saves the MCP registry\'s servers and lists', async () => {
    const daemon = await boot();
    await vi.waitFor(() => expect(document.querySelector('[data-slot="mcp-registry"]')).not.toBeNull());
    await type(document.querySelector('[aria-label="MCP server lists"]') as HTMLTextAreaElement, 'all docs\nrepo octo/tools');
    await act(async () => { button(document.querySelector('[data-slot="mcp-registry"]')!, 'Save')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/mcp-registry').at(-1)?.body).toEqual({
      servers: REGISTRY.servers, all: ['docs'], orgs: {}, repos: { 'octo/tools': [] }, machines: {},
    }));
  });

  it('fills in a SpannerCG preset beside the servers there, to be completed before it is saved (issue #3456)', async () => {
    await boot();
    await vi.waitFor(() => expect(document.querySelector('[data-slot="mcp-registry"]')).not.toBeNull());
    const panel = document.querySelector('[data-slot="mcp-registry"]')!, servers = () => JSON.parse((document.querySelector('[aria-label="MCP servers"]') as HTMLTextAreaElement).value);
    await act(async () => { button(panel, 'SpannerCG (Cloud Spanner)')!.click(); });
    expect(Object.keys(servers())).toEqual(['docs', 'spannercg']);
    expect(servers().spannercg).toEqual(MCP_PRESETS[0]!.server);
    expect(panel.querySelector('[role="alert"]')!.textContent).toContain('give SPANNERCG_SPANNER_PROJECT a value');
    expect(button(panel, 'Save')!.disabled).toBe(true);
    // Filled in once: the name is taken, so neither preset replaces it.
    expect(button(panel, 'SpannerCG (Spanner Omni)')!.disabled).toBe(true);
  });

  it('shows a server\'s last check, checks it again, and saves the check settings (issue #3456)', async () => {
    const daemon = await boot();
    const row = () => document.querySelector('[data-mcp-check="docs"]')!;
    await vi.waitFor(() => expect(row()?.textContent).toContain('failing: fetch failed'));
    await act(async () => { button(row(), 'Check')!.click(); });
    await vi.waitFor(() => expect(row().textContent).toContain('reachable, 1 tool'));
    expect(posted(daemon, '/ui/api/mcp-registry/check').at(-1)?.body).toEqual({ server: 'docs' });
    const panel = document.querySelector('[data-slot="mcp-health"]')!;
    expect(button(panel, 'Save checks')!.disabled).toBe(true);
    await type(document.querySelector('[aria-label="Minutes between checks"]') as HTMLInputElement, '5');
    await act(async () => { button(panel, 'Save checks')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/mcp-registry/health').at(-1)?.body).toEqual({ everyMinutes: 5, onFailing: 'leave-out' }));
  });

  it('shows an index refresh with its commits and its failed run, runs it, and saves a new one (issue #3456 part 4)', async () => {
    const daemon = await boot();
    const row = () => document.querySelector('[data-index-refresh="docs octo/tools"]')!;
    await vi.waitFor(() => expect(row()?.textContent).toContain('indexed at aaaaaaa, stale: the landing branch is at bbbbbbb; the last refresh failed: exit code 1'));
    expect(button(row(), 'Grant the vault')).toBeTruthy();
    await act(async () => { button(row(), 'Refresh now')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/mcp-registry/refresh').at(-1)?.body).toEqual({ action: 'run', server: 'docs', repo: 'octo/tools' }));
    const panel = document.querySelector('[data-slot="index-refreshes"]')!, field = (name: string) => panel.querySelector(`[aria-label="${name}"]`) as HTMLInputElement;
    await vi.waitFor(() => expect(field('Repository of the index')).toBeTruthy());
    expect(button(panel, 'Save refresh')!.disabled).toBe(true);
    await type(field('Repository of the index'), 'octo/site');
    await type(field('Sandbox template of the refresh'), 'writer');
    await type(field('SCIP paths'), 'a.scip b.scip');
    await vi.waitFor(() => expect(button(panel, 'Save refresh')!.disabled).toBe(false));
    await act(async () => { button(panel, 'Save refresh')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/mcp-registry/refresh').at(-1)?.body).toEqual({ action: 'save', server: 'docs', repo: 'octo/site', template: 'writer', scip: ['a.scip', 'b.scip'] }));
  });

  it('accepts a pin candidate, and offers no Accept for a tool in conflict', async () => {
    const daemon = await boot();
    await vi.waitFor(() => expect(document.querySelector('[data-pin-tool="search"]')).not.toBeNull());
    const conflict = document.querySelector('[data-pin-tool="fetch"]')!;
    expect(conflict.textContent).toContain('conflict');
    expect(button(conflict, 'Accept')).toBeUndefined();
    await act(async () => { button(document.querySelector('[data-pin-tool="search"]')!, 'Accept')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/mcp-registry/pins').at(-1)?.body).toEqual({ server: 'docs', tools: ['search'] }));
    await vi.waitFor(() => expect(document.querySelector('[data-pin-tool="search"]')).toBeNull());
  });

  it('sets a server\'s header secret, and shows only its last four', async () => {
    const daemon = await boot();
    await vi.waitFor(() => expect(document.querySelector('[data-mcp-secret="docs authorization"]')).not.toBeNull());
    const row = document.querySelector('[data-mcp-secret="docs authorization"]')!;
    expect(row.textContent).toContain('Not set');
    await type(row.querySelector('[aria-label="Secret of docs authorization"]') as HTMLInputElement, 'Bearer abcdwxyz');
    await act(async () => { button(row, 'Set')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/mcp-registry/secrets').at(-1)?.body).toEqual({ server: 'docs', header: 'authorization', action: 'set', value: 'Bearer abcdwxyz' }));
    await vi.waitFor(() => expect(document.querySelector('[data-mcp-secret="docs authorization"]')!.textContent).toContain('…wxyz'));
    expect(document.body.textContent).not.toContain('Bearer abcdwxyz');
  });
});
