// @vitest-environment happy-dom
// Issue #3322: the agent-call audit in the UI (#agent-calls), rendered inside the whole app against a fake of the daemon's
// HTTP surface. It lists the records of every part of the hopper; the filters and the search, applied together, are the
// query of GET /api/agent-calls; older pages load after the cursor; a record opens with its dialogue as turns; a job's link
// (#agent-calls/job=<id>) lists its calls; a viewer reads none.
//
// Feature: the agent-call audit view
//   Scenario: the list, filtered and searched, and older pages
//   Scenario: a record opens with its dialogue as turns
//   Scenario: a job's calls, and a viewer
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const T = '2026-12-14T10:00:00.000Z';
const record = (id: string, subsystem: string, jobId?: string) => ({
  id, class: subsystem === 'job' ? 'job' : 'supporting', caller: { subsystem, actor: { kind: 'hopper' } }, callee: { harness: 'claude-code', requestedModel: 'opus' },
  scope: jobId ? { jobId } : {}, startedAt: T, deadlineAt: T, endedAt: T, durationMs: 1500, outcome: 'answered', usageEvents: [],
  use: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, costUsd: 0.0123 },
});
const PAGE1 = { calls: [record('c-job', 'job', 'job-1234567890'), record('c-watch', 'room-watcher', 'job-2'), record('c-q', 'questions:L1', 'job-1234567890')], next: 'cursor-1' };
const PAGE2 = { calls: [record('c-fence', 'fencing', 'job-1234567890'), record('c-jev', 'jev:intake-order')] };
const ONE = { call: record('c-job', 'job', 'job-1234567890'), dialogue: { turns: [{ index: 0, at: T, prompt: 'Fix the tokenizer', parts: [{ kind: 'text', text: 'Fixed the **tokenizer**.' }] }] } };

let gets: string[] = [];

function fakeDaemon(role: 'operator' | 'viewer') {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const routes: Record<string, unknown> = {
    '/api/health': { ok: true, version: '0', router: 'pass-through', fallback: false, executors: [], uptimeS: 1 },
    '/api/queue': { waiting: [], running: [], operatorLed: [], parked: [], waitingAnswer: [], ended: [], locked: [] },
    '/api/machines': { machines: [] }, '/api/decisions': { decisions: [] }, '/api/events': { events: [] }, '/api/questions': { questions: [] },
    '/api/sources': { sources: [] }, '/api/usage': { readings: [], sources: [], limits: { soft: 0.7, hard: 0.95 }, machines: [] }, '/api/accounts': { accounts: [] },
    '/api/agent-calls/c-job': ONE,
  };
  return vi.fn(async (input: string) => {
    const url = String(input), path = url.split('?')[0]!;
    if (path === '/ui/api/session') return json({ authenticated: true, expiresAt: '2099-01-01T00:00:00.000Z', user: { role, realm: 'local', name: 'login code' }, signIn: { local: true, origin: location.origin, realms: [] } });
    if (path === '/api/agent-calls') {
      gets.push(url);
      return json(url.includes('cursor=cursor-1') ? PAGE2 : PAGE1);
    }
    if (path.startsWith('/ui/api/')) return json({});
    return json(routes[path] ?? {});
  });
}

class FakeEventSource {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  addEventListener(): void {}
  close(): void {}
}

let root: Root | undefined;

async function boot(hash: string, role: 'operator' | 'viewer' = 'operator'): Promise<void> {
  gets = [];
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  window.location.hash = hash;
  localStorage.clear();
  localStorage.setItem('jh_session', 'a'.repeat(64));
  vi.stubGlobal('fetch', fakeDaemon(role));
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

const rows = () => [...document.querySelectorAll<HTMLElement>('[data-agent-call]')].map((r) => r.dataset.agentCall);
const button = (text: RegExp) => [...document.querySelectorAll('button')].find((b) => text.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
/** Types into a field as a person does: React reads the value through its own setter. */
function type(name: string, value: string): void {
  const el = document.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-slot="audit-filters"] [name="${name}"]`)!;
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}

describe('the agent-call audit view (issue #3322)', () => {
  it('lists the records; the filters and the search are the query; older pages load after the cursor', async () => {
    await boot('#agent-calls');
    await vi.waitFor(() => expect(rows()).toEqual(['c-job', 'c-watch', 'c-q']));
    expect(gets[0]).toBe('/api/agent-calls');
    const first = document.querySelector('[data-agent-call="c-job"]')!;
    expect(first.textContent).toContain('claude-code · opus');
    expect(first.textContent).toContain('120 tokens · $0.0123');
    expect(first.querySelector('a[href="#job/job-1234567890"]')).not.toBeNull();

    await act(async () => { button(/Load older calls/)!.click(); });
    await vi.waitFor(() => expect(rows()).toEqual(['c-job', 'c-watch', 'c-q', 'c-fence', 'c-jev']));
    expect(gets.at(-1)).toBe('/api/agent-calls?cursor=cursor-1');
    expect(button(/Load older calls/)).toBeUndefined();

    await act(async () => { type('q', 'tokenizer crash'); type('caller', 'questions'); type('class', 'supporting'); type('repo', 'acme/parser'); });
    await act(async () => { button(/^Apply$/)!.click(); });
    await vi.waitFor(() => expect(gets.at(-1)).toBe('/api/agent-calls?caller=questions&class=supporting&repo=acme%2Fparser&q=tokenizer+crash'));
    await act(async () => { button(/^Clear$/)!.click(); });
    await vi.waitFor(() => expect(gets.at(-1)).toBe('/api/agent-calls'));
  });

  it('opens a record with its caller, callee, tokens, cost and its dialogue as turns', async () => {
    await boot('#agent-calls');
    await vi.waitFor(() => expect(rows()).toContain('c-job'));
    await act(async () => { (document.querySelector('[data-agent-call="c-job"]') as HTMLElement).click(); });
    await vi.waitFor(() => expect(document.querySelector('[data-slot="agent-call-dialogue"]')).not.toBeNull());
    expect(window.location.hash).toBe('#agent-calls/c-job');
    const view = document.querySelector('[data-slot="agent-call-record"]')!;
    expect(view.textContent).toContain('job (the hopper)');
    expect(view.textContent).toContain('120 tokens · $0.0123');
    expect(view.textContent).toContain('Fix the tokenizer');
    expect(view.querySelector('strong')?.textContent).toBe('tokenizer');
  });

  it('a job\'s link lists its calls; a viewer reads none', async () => {
    await boot('#agent-calls/job=job-1234567890');
    await vi.waitFor(() => expect(gets[0]).toBe('/api/agent-calls?job=job-1234567890'));
    expect(document.querySelector<HTMLInputElement>('[data-slot="audit-filters"] [name="job"]')!.value).toBe('job-1234567890');
    act(() => root?.unmount());
    await boot('#agent-calls', 'viewer');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Reading the agent calls needs the operator role.'));
    expect(gets).toEqual([]);
  });
});
