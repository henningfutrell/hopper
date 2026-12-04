// @vitest-environment happy-dom
// Issue #3025 part 2: the waiting room, a tab of Jobs, rendered in happy-dom inside the whole app against a fake of the
// daemon's HTTP surface. A compact list: each job in the room with its reason (default hold, wait tag, blocked on #N),
// ready or blocked; the filters; Release and Hold on a row; the room order; the rows ticked released, held or rejected
// at once; the dependent chains. Settings → Waiting room saves the whole setting.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const J1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const J2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const J3 = 'aaaaaaaa-0000-4000-8000-000000000003';
const SETTINGS = { disposition: 'wait', waitLabels: ['hopper:wait', 'wait'], hotLabels: ['hopper:hot', 'hot'], dependencyHolds: true, overrides: [], order: 'priority', priorityLevels: [{ name: 'high', min: 75 }, { name: 'normal', min: 25 }, { name: 'low', min: 0 }] };
const entry = (jobId: string, number: number, o: Record<string, unknown> = {}) => ({
  jobId, title: `Step ${number}`, url: `https://github.com/octo/app/issues/${number}`, repo: 'octo/app', number, source: 'github', priority: 50,
  queuedAt: '2026-12-02T10:00:00.000Z', kind: 'default', reason: 'waiting room: the default is to wait; release it, or tag it hopper:hot', ready: true, on: [], dependsOn: [], ...o,
});
const ROOM = {
  settings: SETTINGS, defaults: SETTINGS, gate: 'auto-accept',
  jobs: [
    entry(J1, 1),
    entry(J2, 2, { joinedInto: J1, kind: 'blocked', ready: false, on: ['octo/app#1'], reason: 'waiting room: blocked on octo/app#1', dependsOn: [{ repo: 'octo/app', number: 1, url: 'https://github.com/octo/app/issues/1', state: 'open' }] }),
    entry(J3, 3, { kind: 'wait-tag', reason: 'waiting room: tagged hopper:wait', repo: 'octo/web', url: 'https://github.com/octo/web/issues/3' }),
  ],
};

interface Call { path: string; method: string; body?: Record<string, unknown> }

function fakeDaemon() {
  const calls: Call[] = [];
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const routes: Record<string, unknown> = {
    '/api/health': { ok: true, version: '0', router: 'pass-through', fallback: false, executors: [], uptimeS: 1 },
    '/api/queue': { waiting: [], running: [], operatorLed: [], parked: [], waitingAnswer: [], ended: [], locked: [] },
    '/api/machines': { machines: [] }, '/api/decisions': { decisions: [] }, '/api/events': { events: [] },
    '/api/webhooks': { subscriptions: [] }, '/api/webhooks/deliveries': { deliveries: [] }, '/api/questions': { questions: [] },
    '/api/sources': { sources: [] }, '/api/usage': { readings: [], sources: [], limits: { soft: 0.7, hard: 0.95 }, machines: [] }, '/api/accounts': { accounts: [] },
    '/api/waiting-room': ROOM,
  };
  const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input).split('?')[0]!;
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ path, method: init.method ?? 'GET', ...(body ? { body } : {}) });
    if (path === '/ui/api/session') return json(200, { authenticated: true, expiresAt: '2099-01-01T00:00:00.000Z', user: { role: 'admin', realm: 'github', name: 'alice', instanceAdmin: true }, signIn: { local: true, origin: location.origin, realms: [] } });
    if (path === '/ui/api/waiting-room/settings') return json(200, { settings: body });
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

const row = (id: string): HTMLElement | null => document.querySelector(`[data-room-job="${id}"]`);
const rows = (): string[] => [...document.querySelectorAll('[data-room-job]')].map((e) => e.getAttribute('data-room-job')!);
const button = (in_: ParentNode, text: string): HTMLButtonElement => [...in_.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)! as HTMLButtonElement;
const pick = async (slot: string, value: string) => {
  const s = document.querySelector(`[data-slot="${slot}"]`) as HTMLSelectElement | HTMLInputElement;
  await act(async () => {
    if (s instanceof HTMLInputElement) s.click();
    else { s.value = value; s.dispatchEvent(new Event('change', { bubbles: true })); }
  });
};
const posted = (daemon: ReturnType<typeof fakeDaemon>, path: string) => daemon.calls.filter((c) => c.path === path && c.method === 'POST');

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('the waiting room view (issue #3025, part 2)', () => {
  it('#waiting-room opens the Jobs tab: one compact row per job, its reason and whether it is ready', async () => {
    await boot('#waiting-room');
    await vi.waitFor(() => expect(rows()).toEqual([J1, J2, J3]));
    expect(window.location.hash).toBe('#jobs/waiting-room');
    expect(document.querySelector('[data-waiting-room]')!.textContent).toContain('2 ready · 1 blocked');
    expect(row(J1)!.querySelector('[data-room-reason]')!.textContent).toBe('default hold');
    expect(row(J2)!.querySelector('[data-room-reason]')!.textContent).toBe('blocked: octo/app#1');
    expect(row(J2)!.getAttribute('data-room-ready')).toBe('false');
    expect(row(J3)!.querySelector('[data-room-reason]')!.textContent).toBe('wait tag');
    expect(row(J1)!.querySelector(`a[href="#job/${J1}"]`)).not.toBeNull();
  });

  it('filters by repository, reason and state', async () => {
    await boot('#jobs/waiting-room');
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    await pick('room-filter-repo', 'octo/web');
    expect(rows()).toEqual([J3]);
    await pick('room-filter-repo', '');
    await pick('room-filter-state', 'blocked');
    expect(rows()).toEqual([J2]);
    await pick('room-filter-state', '');
    await pick('room-filter-kind', 'wait-tag');
    expect(rows()).toEqual([J3]);
  });

  it('Release and Hold on a row; Up orders the room', async () => {
    const daemon = await boot('#jobs/waiting-room');
    await vi.waitFor(() => expect(row(J1)).not.toBeNull());
    await act(async () => { button(row(J1)!, 'Release').click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/waiting-room/release').at(-1)?.body).toEqual({ jobIds: [J1] }));
    await act(async () => { button(row(J3)!, 'Hold').click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/waiting-room/hold').at(-1)?.body).toEqual({ jobIds: [J3] }));
    await act(async () => { (row(J3)!.querySelector('[aria-label="Move up"]') as HTMLButtonElement).click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/waiting-room/order').at(-1)?.body).toEqual({ jobIds: [J1, J3, J2] }));
  });

  it('releases the rows ticked at once', async () => {
    const daemon = await boot('#jobs/waiting-room');
    await vi.waitFor(() => expect(row(J1)).not.toBeNull());
    await act(async () => { (row(J1)!.querySelector('input[type="checkbox"]') as HTMLInputElement).click(); });
    await act(async () => { (row(J2)!.querySelector('input[type="checkbox"]') as HTMLInputElement).click(); });
    const bulk = document.querySelector('[data-room-bulk]')!;
    expect(bulk.textContent).toContain('2 selected');
    await act(async () => { button(bulk, 'Release').click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/waiting-room/release').at(-1)?.body).toEqual({ jobIds: [J1, J2] }));
  });

  // Issue #3164 part 5: a person's own join. The rows ticked after the first join the first, in the room order; a joined
  // row says which job it joined and has Unjoin.
  it('joins the rows ticked into the first one, and Unjoin on a joined row', async () => {
    const daemon = await boot('#jobs/waiting-room');
    await vi.waitFor(() => expect(row(J1)).not.toBeNull());
    await act(async () => { (row(J3)!.querySelector('input[type="checkbox"]') as HTMLInputElement).click(); });
    await act(async () => { (row(J1)!.querySelector('input[type="checkbox"]') as HTMLInputElement).click(); });
    await act(async () => { button(document.querySelector('[data-room-bulk]')!, 'Join into the first').click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/waiting-room/join').at(-1)?.body).toEqual({ jobIds: [J3], into: J1 }));

    expect(row(J2)!.textContent).toContain('joined into Step 1');
    await act(async () => { button(row(J2)!, 'Unjoin').click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/waiting-room/unjoin').at(-1)?.body).toEqual({ jobIds: [J2] }));
  });

  it('groups a dependent chain: the job blocked on #1 comes right after it, one step in', async () => {
    await boot('#jobs/waiting-room');
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    await pick('room-chains', '');
    expect(rows()).toEqual([J1, J2, J3]);
    expect(row(J2)!.textContent).toContain('after octo/app#1');
  });

  it('Settings → Waiting room saves the disposition, the labels, an override, the order and the priority levels', async () => {
    const daemon = await boot('#settings/waiting-room');
    await vi.waitFor(() => expect(document.querySelector('[data-slot="waiting-room-settings"]')).not.toBeNull());
    const form = document.querySelector('[data-slot="waiting-room-settings"]')!;
    await act(async () => { button(form, 'auto-launch').click(); });
    await act(async () => { button(form, 'Add override').click(); });
    const name = form.querySelector('[aria-label="Name"]') as HTMLInputElement;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(name, 'octo/app');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const disposition = form.querySelector('[aria-label="Disposition"]') as HTMLSelectElement;
    await act(async () => { disposition.value = 'wait'; disposition.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { button(form, 'age only').click(); });
    const levels = form.querySelector('[aria-label="Priority levels"]') as HTMLInputElement;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(levels, 'urgent 90, later 0');
      levels.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { button(form, 'Save').click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/waiting-room/settings').at(-1)?.body).toEqual({
      ...SETTINGS, disposition: 'auto-launch', overrides: [{ scope: 'repo', name: 'octo/app', disposition: 'wait' }], order: 'oldest', priorityLevels: [{ name: 'urgent', min: 90 }, { name: 'later', min: 0 }],
    }));
  });
});
