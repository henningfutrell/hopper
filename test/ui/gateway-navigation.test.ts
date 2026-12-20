// @vitest-environment happy-dom
// Issue #3444: behind an auth gateway a click on a navigation link changes the view in the page and never loads the page
// again. A session that ended is taken again from the token the gateway forwards, and the refused call is sent again. The
// whole app against a fake of the daemon's HTTP surface, which knows which session token is live.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const signIn = { local: false, none: null, password: false, passkeys: false, gateway: true, origin: location.origin, realms: [], devices: [], required: false };
const ada = { id: 'u1', name: 'ada', role: 'admin', realm: 'edge', identity: 'Ada', superAdmin: false, instanceAdmin: true };

interface Daemon { live: string; user: typeof ada; gateway: 'signs-in' | 'asks-the-person'; signIns: number; refuses?: string }

const READS: Record<string, unknown> = {
  '/api/health': { ok: true, version: '0', router: 'pass-through', fallback: false, executors: [], uptimeS: 1 },
  '/api/queue': { waiting: [], running: [], operatorLed: [], parked: [], waitingAnswer: [], ended: [], locked: [], gate: { mode: 'review', autoAcceptPerHour: null }, presort: { sorter: 'oldest-first', jobIds: [], reject: [] } },
  '/api/machines': { machines: [] }, '/api/decisions': { decisions: [] }, '/api/events': { events: [] },
  '/api/webhooks': { subscriptions: [] }, '/api/webhooks/deliveries': { deliveries: [] },
  '/api/questions': { questions: [] }, '/api/sources': { sources: [] },
  '/api/usage': { readings: [], sources: [], limits: { soft: 0.7, hard: 0.95 }, machines: [] }, '/api/accounts': { accounts: [] },
};

const serve = (d: Daemon) => vi.fn(async (input: string, init: RequestInit = {}) => {
  const path = String(input).split('?')[0]!;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const live = (init.headers as Record<string, string> | undefined)?.['x-hopper-session'] === d.live;
  if (path === '/ui/api/session') return json(200, live ? { authenticated: true, user: d.user, signIn } : { authenticated: false, signIn });
  if (path === '/ui/auth/gateway') {
    // A gateway that must ask the person answers a fetch with a redirect to its identity provider, which the browser blocks.
    if (d.gateway === 'asks-the-person') throw new TypeError('Failed to fetch');
    d.live = `session-${++d.signIns}`;
    return json(200, { token: d.live });
  }
  if (init.method === 'POST') return live ? json(200, { ok: true }) : json(403, { error: 'missing or invalid x-hopper-session', session: 'ended' });
  if (!live || path === d.refuses) return json(401, { error: 'sign in to read' });
  return path in READS ? json(200, READS[path]) : json(404, { error: 'not found' });
});

let streams: string[] = [];
class FakeEventSource {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(url: string) { streams.push(url); }
  addEventListener(): void {}
  close(): void {}
}

interface Store { act(path: string, body?: unknown): Promise<boolean>; refreshHealth(): Promise<void>; recheckSession(): Promise<void>; useHopper: { getState(): { authed: boolean } } }
let root: Root | undefined;

async function open(over: Partial<Daemon> = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  localStorage.clear();
  localStorage.setItem('jh_session', 'first');
  window.location.hash = '#dashboard';
  streams = [];
  const d: Daemon = { live: 'first', user: ada, gateway: 'signs-in', signIns: 0, ...over };
  const fetch = serve(d);
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('EventSource', FakeEventSource);
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  vi.resetModules();
  const app = '../../ui/src/app/app.tsx'; // browser code, type-checked by ui/tsconfig.json: imported by path
  const index = '../../ui/src/store/index.ts';
  const { App } = (await import(app)) as { App: () => ReturnType<typeof createElement> };
  const store = (await import(index)) as Store;
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(App)); });
  await vi.waitFor(() => expect(document.querySelector('a[href="#sources"]')).not.toBeNull());
  return { d, fetch, reload, store };
}

const click = (view: string) => act(async () => {
  (document.querySelector(`a[href="#${view}"]`) as HTMLAnchorElement).click();
  window.location.hash = `#${view}`;
  window.dispatchEvent(new Event('hashchange'));
  await new Promise((done) => setTimeout(done, 20));
});
const current = () => document.querySelector('a[aria-current="page"]')?.getAttribute('href');

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('navigation behind an auth gateway', () => {
  it('a click changes the view with the session there is: no reload, no new sign-in', async () => {
    const { d, reload } = await open();
    for (const view of ['sources', 'machines', 'jobs', 'settings']) {
      await click(view);
      expect(current()).toBe(`#${view}`);
    }
    expect(reload).not.toHaveBeenCalled();
    expect(d.signIns).toBe(0);
  });

  it('a session that ended is taken again in the page: the view stays, its reads answer, one sign-in for them all', async () => {
    const { d, reload, store } = await open();
    d.live = 'none';
    await click('sources');
    await act(async () => { await Promise.all([store.refreshHealth(), store.refreshHealth(), store.recheckSession()]); });
    expect(reload).not.toHaveBeenCalled();
    expect(current()).toBe('#sources');
    expect(d.signIns).toBe(1);
    expect(localStorage.getItem('jh_session')).toBe('session-1');
    // The event stream goes on with the new session.
    expect(streams.at(-1)).toContain('session=session-1');
  });

  it('a refused change is sent again with the new session', async () => {
    const { d, reload, store } = await open();
    d.live = 'none';
    await act(async () => { expect(await store.act('/ui/api/queue-gate', { mode: 'review' })).toBe(true); });
    expect(d.signIns).toBe(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it('a read refused while the session lives is that read failing: the person stays signed in', async () => {
    const { d, reload, store } = await open();
    d.refuses = '/api/health';
    await act(async () => { await expect(store.refreshHealth()).rejects.toThrow('sign in to read'); });
    expect(reload).not.toHaveBeenCalled();
    expect(d.signIns).toBe(0);
    expect(localStorage.getItem('jh_session')).toBe('first');
    expect(store.useHopper.getState().authed).toBe(true);
  });

  it('a late refusal of the old token does not drop the new session', async () => {
    const { d, fetch, reload, store } = await open();
    const answer = fetch.getMockImplementation()!;
    let late = (): void => {};
    const held = new Promise<void>((done) => { late = done; });
    fetch.mockImplementationOnce(async (input, init) => { await held; return answer(input, init); });
    d.live = 'none';
    const first = store.refreshHealth();
    await act(async () => { await store.recheckSession(); late(); await first; });
    expect(d.signIns).toBe(1);
    expect(localStorage.getItem('jh_session')).toBe('session-1');
    expect(reload).not.toHaveBeenCalled();
  });

  it('a gateway that must ask the person gets the page load it needs, once', async () => {
    const { d, reload, store } = await open({ gateway: 'asks-the-person' });
    d.live = 'none';
    await act(async () => { await Promise.allSettled([store.refreshHealth(), store.refreshHealth()]); });
    await act(async () => { await store.refreshHealth().catch(() => {}); });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a new session of another user loads the page again: nothing of the first user stays', async () => {
    const { d, reload, store } = await open();
    d.live = 'none';
    d.user = { ...ada, id: 'u2', name: 'bob' };
    await act(async () => { await store.refreshHealth().catch(() => {}); });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
