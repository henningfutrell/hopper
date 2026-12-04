// @vitest-environment happy-dom
// Issue #3178 part 7: Settings → Workflows, rendered in happy-dom inside the whole app against a fake of the daemon's HTTP
// surface. An admin turns workflows, session messages and their wake on or off; a person saves a definition, reads its
// versions, begins an instance by its name, reads each instance with the version it pinned, its steps and its verdicts,
// aborts one that runs, and sends a session message to a job.
//
// Feature: Workflows in the UI
//   Scenario: an admin turns workflows on and session messages on
//   Scenario: a person saves a definition and begins an instance of it by its name
//   Scenario: a person reads each instance with its version and aborts one that runs
//   Scenario: a person sends a session message
//   Scenario: an operator changes no setting
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const PIPE = { kind: 'pipeline', name: 'ship', stages: [{ name: 'build', runner: 'job', input: { brief: 'Build it.' } }, { name: 'check', runner: 'job', input: { brief: 'Check it.' } }] };
const SAVED = { name: 'ship', kind: 'pipeline', version: '0123456789abcdef', definition: PIPE, savedAt: '2026-12-03T10:00:00.000Z', by: 'alice', versions: 2 };
const OLDER = { ...SAVED, version: 'fedcba9876543210', savedAt: '2026-12-02T10:00:00.000Z' };
const RUNNING = {
  id: 'saga-1', key: 'u1/first', userId: 'u1', name: 'ship', kind: 'pipeline', version: '0123456789abcdef', state: 'running',
  steps: [{ name: 'stage:build', state: 'done' }, { name: 'stage:check', state: 'pending' }], verdicts: [], createdAt: '2026-12-03T10:00:00.000Z',
};
const ENDED = {
  id: 'saga-0', key: 'u1/judged', userId: 'u1', name: 'review', kind: 'judge-verify', version: 'aaaaaaaaaaaaaaaa', state: 'done', outcome: 'accepted',
  steps: [{ name: 'round-1:workers', state: 'done' }, { name: 'round-1:judge', state: 'done' }],
  verdicts: [{ round: 1, verdict: 'accept', note: 'Both workers agree.' }], createdAt: '2026-12-02T10:00:00.000Z', endedAt: '2026-12-02T11:00:00.000Z',
};

interface Call { path: string; method: string; body?: Record<string, unknown> }

function fakeDaemon(role: 'admin' | 'operator') {
  const calls: Call[] = [];
  let settings = { enabled: false, sessionSend: false, sessionWake: false };
  let instances: Record<string, unknown>[] = [RUNNING];
  let definitions: Record<string, unknown>[] = [SAVED];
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
    if (path === '/api/workflows') return json(200, { settings, instances, ended: [ENDED] });
    if (path === '/api/workflows/definitions') return json(200, { definitions });
    if (path === '/api/workflows/definitions/ship') return json(200, { name: 'ship', versions: [SAVED, OLDER] });
    if (path === '/ui/api/workflows/settings') { settings = { ...settings, ...body }; return json(200, settings); }
    if (path === '/ui/api/workflows/definitions') {
      const d = body!.definition as { name: string; kind: string };
      const saved = { name: d.name, kind: d.kind, version: '1111111111111111', definition: d, savedAt: '2026-12-03T12:00:00.000Z', by: 'alice' };
      definitions = [...definitions.filter((x) => x.name !== d.name), { ...saved, versions: 1 }];
      return json(200, { saved, replayed: false });
    }
    if (path === '/ui/api/workflows/definitions/ship/remove') { definitions = definitions.filter((x) => x.name !== 'ship'); return json(200, { name: 'ship', versions: 2 }); }
    if (path === '/ui/api/workflows') {
      const begun = { ...RUNNING, id: 'saga-2', key: `u1/${String(body!.key)}`, steps: [{ name: 'stage:build', state: 'pending' }, { name: 'stage:check', state: 'pending' }] };
      instances = [...instances, begun];
      return json(200, begun);
    }
    if (path === '/ui/api/workflows/saga-1/abort') {
      const aborted = { ...RUNNING, state: 'compensated', endedAt: '2026-12-03T12:00:00.000Z' };
      instances = instances.filter((x) => x.id !== 'saga-1');
      return json(200, aborted);
    }
    if (path === '/ui/api/session-send') return json(200, { message: { id: 'n1', text: body!.text }, replayed: false, generation: 2, notWoken: 'the job is not parked or waiting' });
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
  window.location.hash = '#settings/workflows';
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

const instance = (id: string): HTMLElement | null => document.querySelector(`[data-workflow-instance="${id}"]`);
const definition = (name: string): HTMLElement | null => document.querySelector(`[data-workflow-definition="${name}"]`);
const button = (in_: ParentNode, text: string): HTMLButtonElement | undefined => [...in_.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const posted = (daemon: ReturnType<typeof fakeDaemon>, path: string) => daemon.calls.filter((c) => c.path === path && c.method === 'POST');
const type = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const click = async (b: HTMLButtonElement | undefined) => { expect(b).toBeDefined(); await act(async () => { b!.click(); }); };
const confirm = async () => {
  await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
  const dialog = document.querySelector('[role="alertdialog"]')!;
  await click([...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() !== 'Cancel') as HTMLButtonElement);
};

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('Settings → Workflows (issue #3178 part 7)', () => {
  it('lists each instance with the version it pinned, its steps and its verdicts, running and ended', async () => {
    await boot();
    await vi.waitFor(() => expect(instance('saga-1')).not.toBeNull());
    const running = instance('saga-1')!.textContent!;
    expect(running).toContain('ship');
    expect(running).toContain('0123456789abcdef');
    expect(running).toContain('running');
    expect(running).toContain('build');
    const ended = instance('saga-0')!.textContent!;
    expect(ended).toContain('aaaaaaaaaaaaaaaa');
    expect(ended).toContain('accepted');
    expect(ended).toContain('Round 1: accept');
    expect(ended).toContain('Both workers agree.');
  });

  it('an admin turns workflows on, then session messages and their wake', async () => {
    const daemon = await boot();
    await vi.waitFor(() => expect(button(document, 'Turn workflows on')).toBeDefined());
    await click(button(document, 'Turn workflows on'));
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/workflows/settings')).toHaveLength(1));
    expect(posted(daemon, '/ui/api/workflows/settings')[0]!.body).toEqual({ enabled: true });
    await click(button(document, 'Turn session messages on'));
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/workflows/settings')).toHaveLength(2));
    expect(posted(daemon, '/ui/api/workflows/settings')[1]!.body).toEqual({ sessionSend: true });
    await click(button(document, 'Let a message wake a job'));
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/workflows/settings')).toHaveLength(3));
    expect(posted(daemon, '/ui/api/workflows/settings')[2]!.body).toEqual({ sessionWake: true });
    await vi.waitFor(() => expect(button(document, 'Turn workflows off')).toBeDefined());
  });

  it('a person saves a definition, reads its versions, and begins an instance of it by its name', async () => {
    const daemon = await boot();
    await vi.waitFor(() => expect(definition('ship')).not.toBeNull());
    expect(definition('ship')!.textContent).toContain('2 versions');
    await click(button(definition('ship')!, 'Versions'));
    await vi.waitFor(() => expect(definition('ship')!.textContent).toContain('fedcba9876543210'));

    await click(button(document, 'Save a definition'));
    const form = document.querySelector('[data-slot="workflow-definition-form"]')!;
    const text = form.querySelector('[aria-label="Definition"]') as HTMLTextAreaElement;
    await type(text, '{ not json');
    expect(form.textContent).toContain('not JSON');
    expect(button(form, 'Save')!.disabled).toBe(true);
    await type(text, JSON.stringify({ ...PIPE, name: 'deploy' }));
    await click(button(form, 'Save'));
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/workflows/definitions')).toHaveLength(1));
    expect(posted(daemon, '/ui/api/workflows/definitions')[0]!.body).toEqual({ definition: { ...PIPE, name: 'deploy' } });
    await vi.waitFor(() => expect(definition('deploy')).not.toBeNull());

    await click(button(definition('ship')!, 'Begin'));
    const begin = definition('ship')!.querySelector('[data-slot="workflow-begin-form"]')!;
    await type(begin.querySelector('[aria-label="Key"]') as HTMLInputElement, 'second');
    await type(begin.querySelector('[aria-label="Input"]') as HTMLTextAreaElement, '{"ticket":"a-1"}');
    await click(button(begin, 'Begin instance'));
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/workflows')).toHaveLength(1));
    expect(posted(daemon, '/ui/api/workflows')[0]!.body).toEqual({ workflow: { name: 'ship' }, key: 'second', input: { ticket: 'a-1' } });
    await vi.waitFor(() => expect(instance('saga-2')).not.toBeNull());
  });

  it('a person aborts an instance that runs, and removes a saved definition', async () => {
    const daemon = await boot();
    await vi.waitFor(() => expect(instance('saga-1')).not.toBeNull());
    expect(button(instance('saga-0')!, 'Abort')).toBeUndefined();
    await click(button(instance('saga-1')!, 'Abort'));
    await confirm();
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/workflows/saga-1/abort')).toHaveLength(1));
    await vi.waitFor(() => expect(instance('saga-1')!.textContent).toContain('compensated'));

    await click(button(definition('ship')!, 'Remove'));
    await confirm();
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/workflows/definitions/ship/remove')).toHaveLength(1));
    await vi.waitFor(() => expect(definition('ship')).toBeNull());
  });

  it('a person sends a session message to a job, once per key', async () => {
    const daemon = await boot();
    await vi.waitFor(() => expect(document.querySelector('[data-slot="session-send-form"]')).not.toBeNull());
    const form = document.querySelector('[data-slot="session-send-form"]')!;
    await type(form.querySelector('[aria-label="Job"]') as HTMLInputElement, 'job-7');
    await type(form.querySelector('[aria-label="Message key"]') as HTMLInputElement, 'handoff-1');
    await type(form.querySelector('[aria-label="Message"]') as HTMLTextAreaElement, 'The build stage is done.');
    await click(button(form, 'Send'));
    await vi.waitFor(() => expect(posted(daemon, '/ui/api/session-send')).toHaveLength(1));
    expect(posted(daemon, '/ui/api/session-send')[0]!.body).toEqual({ to: 'job-7', key: 'handoff-1', text: 'The build stage is done.', wake: false });
  });

  it('an operator sees the setting and changes none of it', async () => {
    await boot('operator');
    await vi.waitFor(() => expect(instance('saga-1')).not.toBeNull());
    expect(document.body.textContent).toContain('Workflows are off');
    expect(button(document, 'Turn workflows on')).toBeUndefined();
    expect(button(instance('saga-1')!, 'Abort')).toBeDefined();
  });
});
