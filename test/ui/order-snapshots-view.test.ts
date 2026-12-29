// @vitest-environment happy-dom
// Issue #3374 part 2: the room's ordering snapshots in the UI, rendered in happy-dom inside the whole app against a fake of
// the daemon's HTTP surface. Each row of the waiting room shows its place in the newest snapshot; the room order history
// lists the snapshots, each with its cause and change, and opens one; the job page shows the job's place now, the reasons
// for it, and each snapshot that moved it.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const J1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const J2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const SETTINGS = { disposition: 'wait', waitLabels: ['hopper:wait'], hotLabels: ['hopper:hot'], dependencyHolds: true, overrides: [], order: 'priority', priorityLevels: [] };
const entry = (jobId: string, number: number) => ({
  jobId, title: `Step ${number}`, url: `https://github.com/octo/app/issues/${number}`, repo: 'octo/app', number, source: 'github', priority: 50,
  queuedAt: '2026-12-14T10:00:00.000Z', kind: 'default', reason: 'waiting room: the default is to wait', ready: true, on: [], dependsOn: [],
});
const reasons = (first: { code: string; text: string }[]) => [...first, { code: 'priority', text: 'priority 50: higher priority goes first' }, { code: 'default', text: 'waiting room: the default is to wait' }];
const place = (jobId: string, number: number, position: number, o: Record<string, unknown> = {}) => ({
  jobId, position, title: `Step ${number}`, repo: 'octo/app', number, priority: 50, kind: 'default', reasons: reasons([]), ...o,
});
const V2 = {
  version: 2, at: '2026-12-14T10:05:00.000Z', fingerprint: 'f2', order: 'priority', cause: { event: 'waiting_room.ordered', by: 'alice' }, changed: ['changed in the room: octo/app#2'],
  context: { room: {}, order: 'o' }, jobs: [place(J2, 2, 1, { from: 2, changed: true, reasons: reasons([{ code: 'room-order', text: 'placed 1 in the room order' }]) }), place(J1, 1, 2, { from: 1 })],
};
const V1 = {
  version: 1, at: '2026-12-14T10:01:00.000Z', fingerprint: 'f1', order: 'priority', cause: { event: 'job.queued' }, changed: ['entered the room: octo/app#2'],
  context: { room: {}, order: 'o' }, jobs: [place(J1, 1, 1), place(J2, 2, 2)],
};
const head = (s: typeof V1) => ({ version: s.version, at: s.at, fingerprint: s.fingerprint, order: s.order, cause: s.cause, changed: s.changed, jobs: s.jobs.length });
const JOB = { id: J1, spec: { executor: 'test', payload: {}, goal: 'Step 1' }, priority: 50, status: 'queued', approved: true, accepted: false, createdAt: '2026-12-14T10:00:00.000Z', updatedAt: '2026-12-14T10:00:00.000Z', attempts: 0 };

function fakeDaemon() {
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const routes: Record<string, unknown> = {
    '/api/health': { ok: true, version: '0', router: 'pass-through', fallback: false, executors: [], uptimeS: 1 },
    '/api/queue': { waiting: [], running: [], operatorLed: [], parked: [], waitingAnswer: [], ended: [], locked: [] },
    '/api/machines': { machines: [] }, '/api/decisions': { decisions: [] }, '/api/events': { events: [] },
    '/api/webhooks': { subscriptions: [] }, '/api/webhooks/deliveries': { deliveries: [] }, '/api/questions': { questions: [] },
    '/api/sources': { sources: [] }, '/api/usage': { readings: [], sources: [], limits: { soft: 0.7, hard: 0.95 }, machines: [] }, '/api/accounts': { accounts: [] },
    '/api/waiting-room': { settings: SETTINGS, defaults: SETTINGS, gate: 'auto-accept', jobs: [entry(J2, 2), entry(J1, 1)] },
    '/api/waiting-room/order-snapshots/latest': { snapshot: V2 }, '/api/waiting-room/order-snapshots/1': { snapshot: V1 }, [`/api/jobs/${J1}`]: JOB,
  };
  return vi.fn(async (input: string) => {
    const [path, query = ''] = String(input).split('?') as [string, string?];
    if (path === '/ui/api/session') return json(200, { authenticated: true, expiresAt: '2099-01-01T00:00:00.000Z', user: { role: 'admin', realm: 'github', name: 'alice', instanceAdmin: true }, signIn: { local: true, origin: location.origin, realms: [] } });
    if (path === '/api/waiting-room/order-snapshots') {
      const jobId = new URLSearchParams(query).get('jobId');
      return json(200, { snapshots: [head(V2), head(V1)], ...(jobId ? { places: [V2, V1].map((s) => ({ version: s.version, at: s.at, place: s.jobs.find((p) => p.jobId === jobId), cause: s.cause, changed: s.changed })) } : {}) });
    }
    return path in routes ? json(200, routes[path]) : json(404, { error: 'not found' });
  });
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
  vi.stubGlobal('fetch', fakeDaemon());
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.resetModules();
  const app = '../../ui/src/app/app.tsx'; // browser code, type-checked by ui/tsconfig.json: imported by path
  const { App } = (await import(app)) as { App: () => ReturnType<typeof createElement> };
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(App)); });
}

const button = (in_: ParentNode, text: string): HTMLButtonElement | undefined => [...in_.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('ordering snapshots in the UI (issue #3374 part 2)', () => {
  it('a room row shows its place, and the history lists each snapshot with its cause and change, and opens one', async () => {
    await boot('#jobs/waiting-room');
    await vi.waitFor(() => expect(document.querySelector(`[data-room-job="${J2}"] [data-slot="room-place"]`)).not.toBeNull());
    const tag = document.querySelector(`[data-room-job="${J2}"] [data-slot="room-place"]`)!;
    expect(tag.textContent).toBe('room place 1 · up from 2');
    expect(tag.getAttribute('title')).toBe('place 1 of 2 because placed 1 in the room order; priority 50: higher priority goes first; waiting room: the default is to wait');
    // Folded at first (issue #3504), so the jobs that wait stay in view: its title opens it.
    const history = await vi.waitFor(() => { const t = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="panel-toggle"]')].find((b) => b.textContent?.includes('Room order history')); expect(t).toBeDefined(); return t!; });
    expect(history.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[data-slot="order-history"]')).toBeNull();
    await act(async () => { history.click(); });
    await vi.waitFor(() => expect(document.querySelectorAll('[data-slot="order-history"] [data-order-version]')).toHaveLength(2));
    const [v2, v1] = [...document.querySelectorAll('[data-slot="order-history"] [data-order-version]')] as HTMLElement[];
    expect(v2!.textContent).toContain('2 jobs · by waiting_room.ordered by alice');
    expect(v2!.textContent).toContain('changed in the room: octo/app#2');
    await act(async () => { button(v1!, 'View')!.click(); });
    await vi.waitFor(() => expect(v1!.querySelectorAll('[data-order-job]')).toHaveLength(2));
    expect(v1!.querySelector(`[data-order-job="${J1}"]`)!.textContent).toContain('new in the room');
  });

  it('the job page shows the job\'s place now with the reasons, and each snapshot that moved it', async () => {
    await boot(`#job/${J1}`);
    await vi.waitFor(() => expect(document.querySelector('[data-slot="job-place"]')).not.toBeNull());
    expect(document.querySelector('[data-slot="job-place"]')!.textContent).toBe('place 2 of 2 because priority 50: higher priority goes first; waiting room: the default is to wait');
    const lines = [...document.querySelectorAll('[data-slot="job-place-history"] li')].map((l) => l.textContent ?? '');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('place 2 (down from 1)');
    expect(lines[0]).toContain('by waiting_room.ordered by alice: changed in the room: octo/app#2');
    expect(lines[1]).toContain('place 1 (new in the room)');
  });
});
