// @vitest-environment happy-dom
// Issue #3026 part 3: the waiting room watcher in the UI, rendered in happy-dom inside the whole app against a fake of the
// daemon's HTTP surface. Each row of the waiting room shows the newest act of the watcher that names its job, with Confirm
// and Undo while no person answered it, and its whole trail on request; the room log lists the watcher's acts and runs,
// newest first. Settings → Waiting room saves the watcher's whole setting.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const J1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const J2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const SETTINGS = { disposition: 'wait', waitLabels: ['hopper:wait'], hotLabels: ['hopper:hot'], dependencyHolds: true, overrides: [], order: 'priority', priorityLevels: [] };
const WATCHER_DEFAULTS = { level: 'advisory', overrides: [], sources: [] };
const entry = (jobId: string, number: number, o: Record<string, unknown> = {}) => ({
  jobId, title: `Step ${number}`, url: `https://github.com/octo/app/issues/${number}`, repo: 'octo/app', number, source: 'github', priority: 50,
  queuedAt: '2026-12-02T10:00:00.000Z', kind: 'default', reason: 'waiting room: the default is to wait', ready: true, on: [], dependsOn: [], ...o,
});
const A1 = { id: 'act-1', runId: 'run-1', at: '2026-12-02T10:05:00.000Z', trigger: 'event', event: 'job.queued', level: 'advisory', kind: 'promote', reason: 'ready, and nothing at work touches it', jobId: J1, outcome: 'suggested', why: 'advisory only suggests it' };
const A0 = { id: 'act-0', runId: 'run-0', at: '2026-12-02T10:01:00.000Z', trigger: 'sweep', level: 'advisory', kind: 'flag', reason: 'the spec is thin', jobId: J1, outcome: 'suggested', settled: { how: 'undone', by: 'alice', at: '2026-12-02T10:02:00.000Z' } };
const A2 = { id: 'act-2', runId: 'run-1', at: '2026-12-02T10:05:00.000Z', trigger: 'event', level: 'advisory', kind: 'skip', reason: 'tagged to wait', jobId: J2, outcome: 'skipped', why: 'the watcher skipped it' };
const RUN = { jobId: 'run-job-1', startedAt: '2026-12-02T10:04:00.000Z', trigger: 'event', event: 'job.queued', room: 2, atWork: 0, ended: { at: '2026-12-02T10:05:00.000Z', outcome: 'recorded', acts: 2, dropped: 0 } };
const ROOM = { settings: SETTINGS, defaults: SETTINGS, gate: 'auto-accept', jobs: [entry(J1, 1, { lastAct: A1 }), entry(J2, 2, { lastAct: A2 })] };
const WATCHER = { settings: WATCHER_DEFAULTS, defaults: WATCHER_DEFAULTS, acts: [A1, A2, A0], runs: [RUN], skipped: { sinceLastRun: 3, lastDay: 40 } };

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
    '/api/waiting-room': ROOM, '/api/waiting-room/watcher': WATCHER,
  };
  const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input).split('?')[0]!;
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ path, method: init.method ?? 'GET', ...(body ? { body } : {}) });
    if (path === '/ui/api/session') return json(200, { authenticated: true, expiresAt: '2099-01-01T00:00:00.000Z', user: { role: 'admin', realm: 'github', name: 'alice', instanceAdmin: true }, signIn: { local: true, origin: location.origin, realms: [] } });
    if (path === '/ui/api/waiting-room/watcher/settings') return json(200, { settings: body });
    if (path.startsWith('/ui/api/waiting-room/watcher/acts/')) return json(200, { ...A1, settled: { how: path.endsWith('/confirm') ? 'confirmed' : 'undone', by: 'alice', at: '2026-12-02T10:06:00.000Z' } });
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

describe('the waiting room watcher in the UI (issue #3026 part 3)', () => {
  it('a row shows the newest act on its job; Confirm and Undo answer it, and a skipped act takes neither', async () => {
    const daemon = await boot('#jobs/waiting-room');
    await vi.waitFor(() => expect(row(J1)?.querySelector('[data-room-act]')).not.toBeNull());
    const shown = row(J1)!.querySelector('[data-room-act]')!;
    expect(shown.textContent).toContain('suggested: promote onto the queue');
    expect(shown.textContent).toContain('ready, and nothing at work touches it');
    await act(async () => { button(shown, 'Confirm')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, `/ui/api/waiting-room/watcher/acts/${A1.id}/confirm`)).toHaveLength(1));
    await act(async () => { button(row(J1)!.querySelector('[data-room-act]')!, 'Undo')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, `/ui/api/waiting-room/watcher/acts/${A1.id}/undo`)).toHaveLength(1));
    const skipped = row(J2)!.querySelector('[data-room-act]')!;
    expect(skipped.textContent).toContain('skipped: skip');
    expect(button(skipped, 'Confirm')).toBeUndefined();
    expect(button(skipped, 'Undo')).toBeUndefined();
  });

  it('Trail on a row lists every act on its job, newest first, with a person\'s answer', async () => {
    await boot('#jobs/waiting-room');
    await vi.waitFor(() => expect(row(J1)?.querySelector('[data-room-act]')).not.toBeNull());
    expect(row(J1)!.querySelector('[data-room-trail]')).toBeNull();
    await act(async () => { button(row(J1)!, 'Trail')!.click(); });
    const trail = [...row(J1)!.querySelectorAll('[data-room-trail] li')].map((l) => l.textContent ?? '');
    expect(trail).toHaveLength(2);
    expect(trail[0]).toContain('suggested: promote onto the queue');
    expect(trail[1]).toContain('suggested: flag for a person · undone by alice');
    expect(trail[1]).toContain('the spec is thin');
  });

  it('the room log lists the watcher\'s acts and runs, newest first, and the runs it skipped (issue #3374)', async () => {
    await boot('#jobs/waiting-room');
    await vi.waitFor(() => expect(document.querySelectorAll('[data-room-log] li').length).toBe(4));
    const log = [...document.querySelectorAll('[data-room-log] li')].map((l) => l.textContent ?? '');
    expect(log[0]).toContain('promote onto the queue');
    expect(log[0]).toContain('Step 1');
    expect(log[1]).toContain('skipped: skip');
    expect(log[2]).toContain('run on an event (job.queued): 2 in the room, 0 at work · 2 acts kept');
    expect(log[3]).toContain('flag for a person · undone by alice');
    expect(document.querySelector('[data-room-skips]')?.textContent).toBe('3 runs skipped since the last run, 40 runs in the last 24 hours: nothing the watcher reads changed.');
  });

  it('Settings → Waiting room saves the watcher: its level, an override, sources, harness, model and quiet hours', async () => {
    const daemon = await boot('#settings/waiting-room');
    await vi.waitFor(() => expect(document.querySelector('[data-slot="room-watcher-settings"]')).not.toBeNull());
    const form = document.querySelector('[data-slot="room-watcher-settings"]')!;
    await act(async () => { button(form, 'auto-promote')!.click(); });
    expect(form.querySelector('[aria-label="Sweep minutes"]')).toBeNull();
    await act(async () => { button(form, 'Add override')!.click(); });
    await type(form.querySelector('[aria-label="Override name"]') as HTMLInputElement, 'octo/app');
    const level = form.querySelector('[aria-label="Override level"]') as HTMLSelectElement;
    await act(async () => { level.value = 'off'; level.dispatchEvent(new Event('change', { bubbles: true })); });
    await type(form.querySelector('[aria-label="Sources it gardens"]') as HTMLInputElement, 'github');
    await type(form.querySelector('[aria-label="Harness"]') as HTMLInputElement, 'claude');
    await type(form.querySelector('[aria-label="Model"]') as HTMLInputElement, 'opus');
    await type(form.querySelector('[aria-label="Quiet hours from"]') as HTMLInputElement, '22:00');
    await type(form.querySelector('[aria-label="Quiet hours to"]') as HTMLInputElement, '06:00');
    await act(async () => { button(form, 'Save')!.click(); });
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/waiting-room/watcher/settings').at(-1)?.body).toEqual({
      level: 'auto-promote', overrides: [{ scope: 'repo', name: 'octo/app', level: 'off' }], sources: ['github'], harness: 'claude', model: 'opus', quietHours: { from: '22:00', to: '06:00' },
    }));
  });
});
