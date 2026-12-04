// @vitest-environment happy-dom
// Issue #3164 part 7: the Signals in the UI, rendered in happy-dom inside the whole app against a fake of the daemon's HTTP
// surface. The waiting room lists the Signals, newest first, with their trust, links and jobs; a link reads only the Signals
// that name it; a group of related Signals joins its jobs in the room into one. Settings → Waiting room makes a signed
// webhook's signing secret (shown once) and saves the Signal rules.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const J1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const J2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const SETTINGS = { disposition: 'wait', waitLabels: ['hopper:wait'], hotLabels: ['hopper:hot'], dependencyHolds: true, overrides: [], order: 'priority', priorityLevels: [] };
const WATCHER_DEFAULTS = { level: 'advisory', sweepMinutes: 5, overrides: [], sources: [] };
const entry = (jobId: string, number: number) => ({
  jobId, title: `Step ${number}`, url: `https://github.com/octo/app/issues/${number}`, repo: 'octo/app', number, source: 'github', priority: 50,
  queuedAt: '2026-12-03T10:00:00.000Z', kind: 'default', reason: 'waiting room: the default is to wait', ready: true, on: [], dependsOn: [],
});
const PR = { kind: 'pull-request', ref: 'octo/app#9' };
const signal = (n: number, o: Record<string, unknown>) => ({
  id: `sig_${n}`, key: `k${n}`, sourceType: 'github-account', source: 'github', summary: `Signal ${n}`, links: [{ kind: 'repo', ref: 'octo/app' }, PR],
  payload: { labels: [] }, provenance: { author: 'octo' }, trust: 'trusted', priority: 50, hot: false, wait: false, receivedAt: '2026-12-03T10:00:00.000Z', jobIds: [], ...o,
});
const S1 = signal(1, { summary: 'Checkout fails', url: 'https://github.com/octo/app/issues/1', jobIds: [J1], hot: true });
const S2 = signal(2, { sourceType: 'signed-webhook', source: 'alerts', summary: 'Error rate high on checkout', trust: 'pending', jobIds: [J2], links: [PR, { kind: 'incident', ref: 'inc-7' }] });
const SIGNALS = { signals: [S2, S1], groups: [{ link: PR, signalIds: ['sig_2', 'sig_1'] }] };
const ROOM = { settings: SETTINGS, defaults: SETTINGS, gate: 'auto-accept', jobs: [entry(J1, 1), entry(J2, 2)] };
const WEBHOOKS = { webhooks: [
  { source: 'alerts', path: '/signals/webhook/alerts', header: 'x-hopper-signature-256', format: 'hopper', secretFrom: 'hopper', secret: { set: false } },
  { source: 'pd', path: '/signals/webhook/pd', header: 'x-pagerduty-signature', format: 'pagerduty', secretFrom: 'provider', secret: { set: false } },
] };

interface Call { path: string; url: string; method: string; body?: Record<string, unknown> }

function fakeDaemon() {
  const calls: Call[] = [];
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const routes: Record<string, unknown> = {
    '/api/health': { ok: true, version: '0', router: 'pass-through', fallback: false, executors: [], uptimeS: 1 },
    '/api/queue': { waiting: [], running: [], operatorLed: [], parked: [], waitingAnswer: [], ended: [], locked: [] },
    '/api/machines': { machines: [] }, '/api/decisions': { decisions: [] }, '/api/events': { events: [] },
    '/api/webhooks': { subscriptions: [] }, '/api/webhooks/deliveries': { deliveries: [] }, '/api/questions': { questions: [] },
    '/api/sources': { sources: [] }, '/api/usage': { readings: [], sources: [], limits: { soft: 0.7, hard: 0.95 }, machines: [] }, '/api/accounts': { accounts: [] },
    '/api/waiting-room': ROOM, '/api/waiting-room/watcher': { settings: WATCHER_DEFAULTS, defaults: WATCHER_DEFAULTS, acts: [], runs: [] },
    '/api/waiting-room/signal-webhooks': WEBHOOKS, '/api/waiting-room/signal-rules': { rules: [], defaults: { rules: [] } },
  };
  const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input), path = url.split('?')[0]!;
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ path, url, method: init.method ?? 'GET', ...(body ? { body } : {}) });
    if (path === '/ui/api/session') return json(200, { authenticated: true, expiresAt: '2099-01-01T00:00:00.000Z', user: { role: 'admin', realm: 'github', name: 'alice', instanceAdmin: true }, signIn: { local: true, origin: location.origin, realms: [] } });
    if (path === '/api/waiting-room/signals') return json(200, url.includes('link=') ? { signals: [S2], groups: [] } : SIGNALS);
    if (path === '/ui/api/waiting-room/signal-webhooks' && body?.source === 'pd') return json(200, { ...WEBHOOKS.webhooks[1], secret: { set: true, setBy: 'alice', setAt: '2026-12-03T10:00:00.000Z', last4: 'cafe' } });
    if (path === '/ui/api/waiting-room/signal-webhooks') return json(200, { ...WEBHOOKS.webhooks[0], secret: { set: true, setBy: 'alice', setAt: '2026-12-03T10:00:00.000Z', last4: 'beef' }, generatedSecret: 'abc123secretbeef' });
    if (path === '/ui/api/waiting-room/signal-rules') return json(200, body);
    if (path.startsWith('/ui/api/')) return json(200, { jobs: [] });
    return json(200, routes[path] ?? {});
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

async function boot(hash: string) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  window.location.hash = hash;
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
const type = async (el: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('the Signals in the UI (issue #3164 part 7)', () => {
  it('the waiting room lists the Signals, newest first, with their source, trust, tags, links and jobs', async () => {
    await boot('#jobs/waiting-room');
    await vi.waitFor(() => expect(document.querySelectorAll('[data-signal]').length).toBe(2));
    const [first, second] = [...document.querySelectorAll('[data-signal]')] as HTMLElement[];
    expect(first!.dataset.signal).toBe('sig_2');
    expect(first!.textContent).toContain('Error rate high on checkout');
    expect(first!.textContent).toContain('signed-webhook · alerts');
    expect(first!.textContent).toContain('waits for a person');
    expect(first!.textContent).toContain('incident inc-7');
    expect(first!.querySelector(`a[href="#job/${J2}"]`)).not.toBeNull();
    expect(second!.textContent).toContain('Checkout fails');
    expect(second!.textContent).toContain('hot');
    expect(second!.querySelector('a[href="https://github.com/octo/app/issues/1"]')).not.toBeNull();
  });

  it('a link reads only the Signals that name it, and Show all reads them all again', async () => {
    const daemon = await boot('#jobs/waiting-room');
    await vi.waitFor(() => expect(document.querySelectorAll('[data-signal]').length).toBe(2));
    const link = [...document.querySelectorAll('[data-signal="sig_2"] [data-signal-link]')].find((b) => b.textContent?.includes('inc-7')) as HTMLButtonElement;
    await act(async () => { link.click(); });
    await vi.waitFor(() => expect(daemon.calls.some((c) => c.url === `/api/waiting-room/signals?limit=100&link=${encodeURIComponent('incident:inc-7')}`)).toBe(true));
    await vi.waitFor(() => expect(document.querySelectorAll('[data-signal]').length).toBe(1));
    await act(async () => { button(document.querySelector('[data-signals]')!, 'Show all')!.click(); });
    await vi.waitFor(() => expect(document.querySelectorAll('[data-signal]').length).toBe(2));
  });

  it('a group of related Signals joins its jobs in the room into the first one', async () => {
    const daemon = await boot('#jobs/waiting-room');
    await vi.waitFor(() => expect(document.querySelector('[data-signal-group]')).not.toBeNull());
    const group = document.querySelector('[data-signal-group]')!;
    expect(group.textContent).toContain('pull request octo/app#9');
    expect(group.textContent).toContain('2 Signals');
    await act(async () => { button(group, 'Join in the room')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/waiting-room/join').at(-1)?.body).toEqual({ jobIds: [J2], into: J1, reason: 'related: pull request octo/app#9' }));
  });

  it('Settings → Waiting room makes a signed webhook\'s signing secret and shows it once', async () => {
    const daemon = await boot('#settings/waiting-room');
    await vi.waitFor(() => expect(document.querySelector('[data-signal-webhook="alerts"]')).not.toBeNull());
    const hook = document.querySelector('[data-signal-webhook="alerts"]')!;
    expect(hook.textContent).toContain('/signals/webhook/alerts');
    expect(hook.textContent).toContain('x-hopper-signature-256');
    expect(hook.textContent).toContain('no signing secret');
    await act(async () => { button(hook, 'Make secret')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/waiting-room/signal-webhooks').at(-1)?.body).toEqual({ source: 'alerts', action: 'make' }));
    await vi.waitFor(() => expect(document.querySelector('[data-generated-secret]')?.textContent).toContain('abc123secretbeef'));
    expect(document.querySelector('[data-signal-webhook="alerts"]')!.textContent).toContain('…beef');
  });

  it('Settings → Waiting room sets the secret PagerDuty made for an alert webhook (part 8), never shown back', async () => {
    const daemon = await boot('#settings/waiting-room');
    await vi.waitFor(() => expect(document.querySelector('[data-signal-webhook="pd"]')).not.toBeNull());
    const hook = document.querySelector('[data-signal-webhook="pd"]')!;
    expect(hook.textContent).toContain('PagerDuty');
    expect(hook.textContent).toContain('x-pagerduty-signature');
    expect(button(hook, 'Make secret')).toBeUndefined();
    await type(hook.querySelector('[aria-label="Signing secret of pd"]') as HTMLInputElement, 'pagerduty-made-this-secret');
    await act(async () => { button(hook, 'Set secret')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/waiting-room/signal-webhooks').at(-1)?.body).toEqual({ source: 'pd', action: 'set', value: 'pagerduty-made-this-secret' }));
    await vi.waitFor(() => expect(document.querySelector('[data-signal-webhook="pd"]')!.textContent).toContain('…cafe'));
    expect(document.querySelector('[data-generated-secret]')).toBeNull();
    expect((document.querySelector('[aria-label="Signing secret of pd"]') as HTMLInputElement).value).toBe('');
  });

  it('Settings → Waiting room saves the Signal rules', async () => {
    const daemon = await boot('#settings/waiting-room');
    await vi.waitFor(() => expect(document.querySelector('[data-slot="signal-rules"]')).not.toBeNull());
    const form = document.querySelector('[data-slot="signal-rules"]')!;
    await act(async () => { button(form, 'Add rule')!.click(); });
    await type(form.querySelector('[aria-label="Rule name"]') as HTMLInputElement, 'pages');
    const scope = form.querySelector('[aria-label="Rule scope"]') as HTMLSelectElement;
    await act(async () => { scope.value = 'source'; scope.dispatchEvent(new Event('change', { bubbles: true })); });
    await type(form.querySelector('[aria-label="Rule target"]') as HTMLInputElement, 'alerts');
    await type(form.querySelector('[aria-label="Rule labels"]') as HTMLInputElement, 'sev1, page');
    await type(form.querySelector('[aria-label="Rule least priority"]') as HTMLInputElement, '80');
    await act(async () => { (form.querySelector('[aria-label="Rule approves"]') as HTMLInputElement).click(); });
    await act(async () => { button(form, 'Save')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/waiting-room/signal-rules').at(-1)?.body).toEqual({
      rules: [{ name: 'pages', scope: 'source', target: 'alerts', labels: ['sev1', 'page'], minPriority: 80, approve: true, hot: true }],
    }));
  });
});
