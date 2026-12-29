// @vitest-environment happy-dom
// Issue #3341: the health list in the UI, rendered in happy-dom inside the whole app against a fake of the daemon's HTTP
// surface. While a part is red, a banner over every view says so and links to the Health page; the page lists each item
// with its cause, its fix, the fix's command and the place to change; with nothing red there is no banner.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const LANE = {
  id: 'lane:m-1/lane-2:abc', source: 'lane', subsystem: 'm-1/lane-2', severity: 'critical', what: 'The lane m-1/lane-2 is unhealthy',
  firstSeen: '2026-12-09T11:00:00.000Z', lastSeen: '2026-12-09T12:00:00.000Z', count: 3, related: {}, cause: 'Its last 3 starts failed the same way: claude: not signed in',
  fix: { text: 'Open Machines and check the machine of the lane.', setting: '#machines' },
};
const QUESTIONS = {
  id: 'agent-call:questions:def', source: 'agent-call', subsystem: 'questions', severity: 'warning', what: 'Agent calls of questions fail',
  firstSeen: '2026-12-09T11:00:00.000Z', lastSeen: '2026-12-09T11:30:00.000Z', count: 2, related: { jobId: 'job-1234567890' }, cause: 'The call did not end in time.',
  fix: { text: 'Check the question levels.', setting: '#settings/questions', command: 'hopper problem list' }, clearedAt: '2026-12-09T11:45:00.000Z',
};

function fakeDaemon(red: unknown) {
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const routes: Record<string, unknown> = {
    '/api/health': { ok: true, version: '0', router: 'pass-through', fallback: false, executors: [], uptimeS: 1 },
    '/api/queue': { waiting: [], running: [], operatorLed: [], parked: [], waitingAnswer: [], ended: [], locked: [] },
    '/api/machines': { machines: [] }, '/api/decisions': { decisions: [] }, '/api/events': { events: [] }, '/api/questions': { questions: [] },
    '/api/sources': { sources: [] }, '/api/usage': { readings: [], sources: [], limits: { soft: 0.7, hard: 0.95 }, machines: [] }, '/api/accounts': { accounts: [] },
    '/api/red': red,
  };
  return vi.fn(async (input: string) => {
    const path = String(input).split('?')[0]!;
    if (path === '/ui/api/session') return json(200, { authenticated: true, expiresAt: '2099-01-01T00:00:00.000Z', user: { role: 'admin', realm: 'github', name: 'alice', instanceAdmin: true }, signIn: { local: true, origin: location.origin, realms: [] } });
    if (path.startsWith('/ui/api/')) return json(200, {});
    return json(200, routes[path] ?? {});
  });
}

class FakeEventSource {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  addEventListener(): void {}
  close(): void {}
}

let root: Root | undefined;

async function boot(hash: string, red: unknown): Promise<void> {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  window.location.hash = hash;
  localStorage.clear();
  localStorage.setItem('jh_session', 'a'.repeat(64));
  vi.stubGlobal('fetch', fakeDaemon(red));
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.resetModules();
  const app = '../../ui/src/app/app.tsx'; // browser code, type-checked by ui/tsconfig.json: imported by path
  const { App } = (await import(app)) as { App: () => ReturnType<typeof createElement> };
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(App)); });
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('the health list in the UI (issue #3341)', () => {
  it('shows a banner while a part is red, linked to the Health page', async () => {
    await boot('#health', { at: 'now', red: 1, items: [LANE, QUESTIONS] });
    await vi.waitFor(() => expect(document.querySelector('[data-red-banner]')).not.toBeNull());
    const banner = document.querySelector('[data-red-banner]')!;
    expect(banner.textContent).toContain('1 part of the hopper is red: The lane m-1/lane-2 is unhealthy');
    expect(banner.querySelector('a')!.getAttribute('href')).toBe('#health');
  });

  it('is one compact line; Details opens the list of what is red, and the choice stays for the session (issue #3502)', async () => {
    sessionStorage.clear();
    await boot('#health', { at: 'now', red: 1, items: [LANE, QUESTIONS] });
    await vi.waitFor(() => expect(document.querySelector('[data-red-banner]')).not.toBeNull());
    const banner = () => document.querySelector('[data-red-banner]')!;
    expect(banner().querySelector('p')!.className).toContain('truncate');
    expect(banner().querySelector('[data-slot="red-banner-items"]')).toBeNull();
    await act(async () => { banner().querySelector<HTMLButtonElement>('[data-slot="red-banner-toggle"]')!.click(); });
    expect(banner().querySelector('[data-slot="red-banner-items"]')!.textContent).toContain('The lane m-1/lane-2 is unhealthy');
    expect(banner().querySelectorAll('[data-slot="red-banner-items"] li')).toHaveLength(1);
    expect(sessionStorage.getItem('hopper.red-banner.open')).toBe('1');
  });

  it('lists each item with its cause and fix on the Health page; a cleared one is marked', async () => {
    await boot('#health', { at: 'now', red: 1, items: [LANE, QUESTIONS] });
    await vi.waitFor(() => expect(document.querySelectorAll('[data-red-item]')).toHaveLength(2));
    const [lane, questions] = [...document.querySelectorAll('[data-red-item]')];
    expect(lane!.textContent).toContain('critical');
    expect(lane!.textContent).toContain('Likely cause: Its last 3 starts failed the same way: claude: not signed in');
    expect(lane!.textContent).toContain('Fix: Open Machines and check the machine of the lane.');
    expect(lane!.querySelector('a[href="#machines"]')).not.toBeNull();
    expect(questions!.textContent).toContain('cleared');
    expect(questions!.textContent).toContain('hopper problem list');
    expect(questions!.querySelector('a[href="#job/job-1234567890"]')).not.toBeNull();
  });

  it('shows no banner when nothing is red', async () => {
    await boot('#health', { at: 'now', red: 0, items: [] });
    await vi.waitFor(() => expect(document.querySelector('[data-red-none]')).not.toBeNull());
    expect(document.querySelector('[data-red-banner]')).toBeNull();
  });
});
