// @vitest-environment happy-dom
// Issue #3177 part 2: Settings → Conductors, rendered in happy-dom inside the whole app against a fake of the daemon's HTTP
// surface. It lists each conductor and where it stands; an admin makes one (off until turned on), turns one on or off,
// changes and removes one; a person wakes one that is on; Trail lists its events in plain words, a turn's with its job.
//
// Feature: Conductors in the UI
//   Scenario: an admin makes a conductor, turns it on, wakes it, reads its trail and removes it
//   Scenario: an operator wakes a conductor, and makes, changes or removes none
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const C1 = {
  id: 'c1', name: 'release readiness', role: 'release', goal: 'Keep the release green.', enabled: false, heartbeatMinutes: 60, wakeOn: ['job.failed'],
  wakeOnEvent: true, wakeGapMinutes: 5, createdBy: 'alice', createdAt: '2026-12-03T10:00:00.000Z', updatedAt: '2026-12-03T10:00:00.000Z',
};
const TRAIL = [
  { type: 'conductor.turn_ended', at: '2026-12-03T11:02:00.000Z', jobId: 'job-turn-1', data: { conductorId: 'c1', outcome: 'finished', report: 'All green.' } },
  { type: 'conductor.turn_started', at: '2026-12-03T11:00:00.000Z', jobId: 'job-turn-1', data: { conductorId: 'c1', trigger: 'event', event: 'job.failed', changes: 1 } },
  { type: 'conductor.heartbeat', at: '2026-12-03T10:30:00.000Z', data: { conductorId: 'c1' } },
];

interface Call { path: string; method: string; body?: Record<string, unknown> }

function fakeDaemon(role: 'admin' | 'operator') {
  const calls: Call[] = [];
  let conductors = [C1];
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const routes: Record<string, unknown> = {
    '/api/health': { ok: true, version: '0', router: 'pass-through', fallback: false, executors: [], uptimeS: 1 },
    '/api/queue': { waiting: [], running: [], operatorLed: [], parked: [], waitingAnswer: [], ended: [], locked: [] },
    '/api/machines': { machines: [] }, '/api/decisions': { decisions: [] }, '/api/events': { events: [] },
    '/api/webhooks': { subscriptions: [] }, '/api/webhooks/deliveries': { deliveries: [] }, '/api/questions': { questions: [] },
    '/api/sources': { sources: [] }, '/api/usage': { readings: [], sources: [], limits: { soft: 0.7, hard: 0.95 }, machines: [] }, '/api/accounts': { accounts: [] },
  };
  const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input).split('?')[0]!;
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ path, method: init.method ?? 'GET', ...(body ? { body } : {}) });
    if (path === '/ui/api/session') return json(200, { authenticated: true, expiresAt: '2099-01-01T00:00:00.000Z', user: { role, realm: 'github', name: 'alice', instanceAdmin: role === 'admin' }, signIn: { local: true, origin: location.origin, realms: [] } });
    if (path === '/api/conductors') return json(200, { conductors });
    if (path === '/api/conductors/c1') return json(200, { conductor: conductors.find((c) => c.id === 'c1'), trail: TRAIL });
    if (path === '/ui/api/conductors') { const made = { ...C1, ...body, id: 'c2' }; conductors = [...conductors, made]; return json(200, made); }
    const one = /^\/ui\/api\/conductors\/([^/]+)(\/wake|\/remove)?$/.exec(path);
    if (one) {
      const [, id, what] = one;
      if (what === '/remove') { conductors = conductors.filter((c) => c.id !== id); return json(200, { removed: true }); }
      const was = conductors.find((c) => c.id === id)!;
      const next = what === '/wake' ? { ...was, wakeAsked: { by: 'alice', at: new Date().toISOString() } } : { ...was, ...body };
      conductors = conductors.map((c) => (c.id === id ? next : c));
      return json(200, next);
    }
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

async function boot(role: 'admin' | 'operator' = 'admin') {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  window.location.hash = '#settings/conductors';
  localStorage.clear();
  localStorage.setItem('jh_session', 'a'.repeat(64));
  const daemon = fakeDaemon(role);
  vi.stubGlobal('fetch', daemon.fetch);
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.resetModules();
  const app = '../../ui/src/app/app.tsx'; // browser code, type-checked by ui/tsconfig.json: imported by path
  const { App } = (await import(app)) as { App: () => ReturnType<typeof createElement> };
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(App)); });
  return daemon;
}

const card = (id: string): HTMLElement | null => document.querySelector(`[data-conductor="${id}"]`);
const button = (in_: ParentNode, text: string): HTMLButtonElement | undefined => [...in_.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const posted = (daemon: ReturnType<typeof fakeDaemon>, path: string) => daemon.calls.filter((c) => c.path === path && c.method === 'POST');
const type = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const click = async (b: HTMLButtonElement | undefined) => { expect(b).toBeDefined(); await act(async () => { b!.click(); }); };

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('Settings → Conductors (issue #3177 part 2)', () => {
  it('lists each conductor and where it stands', async () => {
    await boot();
    await vi.waitFor(() => expect(card('c1')).not.toBeNull());
    expect(card('c1')!.textContent).toContain('release readiness');
    expect(card('c1')!.textContent).toContain('Keep the release green.');
    expect(card('c1')!.textContent).toContain('off');
  });

  it('an admin makes a conductor, off until turned on', async () => {
    const daemon = await boot();
    await vi.waitFor(() => expect(card('c1')).not.toBeNull());
    await click(button(document, 'New conductor'));
    const form = document.querySelector('[data-slot="conductor-form"]')!;
    await type(form.querySelector('[aria-label="Name"]') as HTMLInputElement, 'ops triage');
    await type(form.querySelector('[aria-label="Role"]') as HTMLInputElement, 'ops');
    await type(form.querySelector('[aria-label="Goal"]') as HTMLTextAreaElement, 'Triage the failed jobs.');
    await type(form.querySelector('[aria-label="Wakes on"]') as HTMLInputElement, 'job.failed, job.finished');
    await type(form.querySelector('[aria-label="Heartbeat minutes"]') as HTMLInputElement, '30');
    await type(form.querySelector('[aria-label="Wakes on Signals about"]') as HTMLInputElement, 'incident:*, service:api');
    await type(form.querySelector('[aria-label="Watches"]') as HTMLInputElement, 'pr octo/app#12, deployment octo/app@production');
    await type(form.querySelector('[aria-label="Reads what it watches, minutes"]') as HTMLInputElement, '10');
    await click(form.querySelector('[aria-label="Own memory"]') as HTMLButtonElement);
    await click(button(form, 'Save'));
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/conductors').at(-1)?.body).toEqual({
      name: 'ops triage', role: 'ops', goal: 'Triage the failed jobs.', enabled: false, heartbeatMinutes: 30, wakeOn: ['job.failed', 'job.finished'], wakeOnEvent: true, wakeGapMinutes: 5,
      maxWorkers: 0, workerRepos: [], workerWaitHours: 24, wakeOnSignals: ['incident:*', 'service:api'], wakeOnMonitors: ['pr octo/app#12', 'deployment octo/app@production'], monitorEveryMinutes: 10, memory: false,
    }));
    await vi.waitFor(() => expect(card('c2')).not.toBeNull());
  });

  it('an admin turns one on with its whole setting, a person wakes it, and Trail lists its events', async () => {
    const daemon = await boot();
    await vi.waitFor(() => expect(card('c1')).not.toBeNull());
    expect(button(card('c1')!, 'Wake')).toBeUndefined();
    await click(button(card('c1')!, 'Turn on'));
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/conductors/c1').at(-1)?.body).toEqual({
      name: 'release readiness', role: 'release', goal: 'Keep the release green.', enabled: true, heartbeatMinutes: 60, wakeOn: ['job.failed'], wakeOnEvent: true, wakeGapMinutes: 5,
      maxWorkers: 0, workerRepos: [], workerWaitHours: 24, wakeOnSignals: [], wakeOnMonitors: [], monitorEveryMinutes: 5, memory: true,
    }));
    await vi.waitFor(() => expect(button(card('c1')!, 'Wake')).toBeDefined());
    await click(button(card('c1')!, 'Wake'));
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/conductors/c1/wake')).toHaveLength(1));
    await vi.waitFor(() => expect(card('c1')!.textContent).toContain('alice woke it'));
    await click(button(card('c1')!, 'Trail'));
    await vi.waitFor(() => expect(card('c1')!.querySelectorAll('[data-conductor-trail] li').length).toBe(3));
    const lines = [...card('c1')!.querySelectorAll('[data-conductor-trail] li')].map((l) => l.textContent ?? '');
    expect(lines[0]).toContain('turn finished: All green.');
    expect(lines[1]).toContain('turn started on a change (job.failed), 1 change');
    expect(lines[2]).toContain('quiet heartbeat: no change, no turn');
    expect(card('c1')!.querySelector('[data-conductor-trail] a[href="#job/job-turn-1"]')).not.toBeNull();
  });

  it('an admin removes one after a confirmation', async () => {
    const daemon = await boot();
    await vi.waitFor(() => expect(card('c1')).not.toBeNull());
    await click(button(card('c1')!, 'Remove'));
    await click(button(document, 'Remove conductor'));
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/conductors/c1/remove')).toHaveLength(1));
    await vi.waitFor(() => expect(card('c1')).toBeNull());
  });

  it('an operator sees the conductors and no way to make, change or remove one', async () => {
    await boot('operator');
    await vi.waitFor(() => expect(card('c1')).not.toBeNull());
    expect(button(document, 'New conductor')).toBeUndefined();
    expect(button(card('c1')!, 'Turn on')).toBeUndefined();
    expect(button(card('c1')!, 'Edit')).toBeUndefined();
    expect(button(card('c1')!, 'Remove')).toBeUndefined();
  });
});
