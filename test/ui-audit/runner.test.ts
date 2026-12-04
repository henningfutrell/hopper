// The runner of the UI audit loop (issue #3232 part 6, design.md "UI audit loop"): at each tick it claims each due target's
// audit slice once in the database, starts the target's browser server (a box beside the hopper, or one on Kubernetes the
// hopper only reaches), opens a session through a browser driver plugin, lets the explorer walk the frontier, closes the
// session, stops the server, and keeps the slice. The loop never ends because one slice found nothing new: the next tick
// after its cadence runs the next slice.
//
// Feature: the runner of the UI audit loop
//   Scenario: a due target's slice runs through its server and its driver, and is kept; it is due again after its cadence
//   Scenario: the loop off, a target off, or a target with no browser server runs nothing
//   Scenario: a server that is still starting is connected to again
//   Scenario: no browser driver plugin, or a server that cannot start, ends the run failed with its reason
//   Scenario: a run a stopped hopper left is taken again only after its budget and a grace time
//   Scenario: the hopper stops: the slice that runs is stopped, and its server too
//   Scenario: a target with a login reads it first, then logs in through the session before the explorer walks (part 9);
//     with no login read, no server starts
import { describe, expect, it } from 'vitest';
import type { BrowserDriver, UiAuditRun, UiObservation, UiState } from '../../src/domain/ui-audit-graph.ts';
import { parseUiAuditSettings, type UiAuditSettings, type UiAuditTarget } from '../../src/domain/ui-audit-settings.ts';
import type { UiVisit } from '../../src/domain/ui-audit-slice.ts';
import { createUiAuditRunner, runDue, type UiAuditRunnerOptions } from '../../src/ui-audit/runner.ts';

const BASE = 'https://app.example.test';
const T0 = new Date('2026-12-04T10:00:00.000Z');

function settingsOf(targets: Record<string, unknown>[], on = true): UiAuditSettings {
  const r = parseUiAuditSettings({ on, targets });
  if ('error' in r) throw new Error(r.error);
  return r.settings;
}
const APP = { name: 'app', baseUrl: BASE, everyMinutes: 30, budget: { steps: 3 }, server: { endpoint: 'ws://browser.audit.svc:3000/' } };

const page = (path: string): UiObservation => ({
  url: `${BASE}${path}`, status: 200, title: path, loadMs: 5, consoleErrors: [], failedRequests: [], overflowX: false, a11y: [],
  elements: path === '/' ? [{ selector: 'a#jobs', kind: 'link', name: 'Jobs', href: `${BASE}/jobs`, enabled: true }] : [],
});

function fakeGraph() {
  const runs = new Map<string, UiAuditRun>();
  return {
    runs,
    states: (_target: string): UiState[] => [],
    run: (target: string) => runs.get(target),
    claimRun(r: { target: string; holder: string; startedAt: string }, prev: string | undefined) {
      if (runs.get(r.target)?.startedAt !== prev) return false;
      runs.set(r.target, { ...r });
      return true;
    },
    endRun(target: string, startedAt: string, end: Omit<UiAuditRun, 'target' | 'holder' | 'startedAt'>) {
      const r = runs.get(target);
      if (r?.startedAt === startedAt) runs.set(target, { ...r, ...end });
    },
  };
}

function harness(settings: UiAuditSettings, over: Partial<UiAuditRunnerOptions> = {}) {
  const calls: string[] = [], logs: string[] = [], kept: { target: string; visits: readonly UiVisit[] }[] = [];
  let now = T0;
  const graph = fakeGraph();
  const driver: BrowserDriver = {
    async open(url) { calls.push(`open ${url}`); return page(new URL(url).pathname); },
    async act(a) { calls.push(`${a.verb} ${a.selector}`); return page('/jobs'); },
    async close() { calls.push('close'); },
  };
  const runner = createUiAuditRunner({
    holder: 'h1', settings: () => settings, graph, now: () => now, connectWaitMs: 0,
    async startServer(t: UiAuditTarget) { calls.push(`server ${t.name}`); return { endpoint: t.server!.endpoint, async stop() { calls.push('server stopped'); } }; },
    async connect(browser, endpoint) { calls.push(`connect ${browser} ${endpoint}`); return driver; },
    async record(t, visits) { kept.push({ target: t.name, visits }); return { visited: visits.length, discovered: 0, changed: 0, skipped: 0, findings: 0, newFindings: 0 }; },
    log: (l) => logs.push(l),
    ...over,
  });
  return { runner, calls, logs, kept, graph, at: (d: Date) => { now = d; } };
}

describe('the runner of the UI audit loop', () => {
  it('runs a due target\'s slice through its server and its driver, keeps it, and runs it again after its cadence', async () => {
    const h = harness(settingsOf([APP]));
    await h.runner.tick();
    expect(h.calls).toEqual([
      'server app', 'connect playwright ws://browser.audit.svc:3000/',
      `open ${BASE}`, `open ${BASE}/jobs`, 'close', 'server stopped',
    ]);
    expect(h.kept.map((k) => [k.target, k.visits.map((v) => v.observation.url)])).toEqual([['app', [`${BASE}/`, `${BASE}/jobs`]]]);
    expect(h.graph.runs.get('app')).toEqual({ target: 'app', holder: 'h1', startedAt: T0.toISOString(), endedAt: T0.toISOString(), stopped: 'frontier', visits: 2 });

    h.calls.length = 0;
    h.at(new Date(T0.getTime() + 10 * 60_000));
    await h.runner.tick();
    expect(h.calls).toEqual([]);
    h.at(new Date(T0.getTime() + 30 * 60_000));
    await h.runner.tick();
    expect(h.calls[0]).toBe('server app');
    expect(h.graph.runs.get('app')?.startedAt).toBe(new Date(T0.getTime() + 30 * 60_000).toISOString());
  });

  it('runs nothing with the loop off, the target off, or no browser server named; says why once', async () => {
    for (const s of [settingsOf([APP], false), settingsOf([{ ...APP, on: false }])]) {
      const h = harness(s);
      await h.runner.tick();
      expect(h.calls).toEqual([]);
      expect(h.graph.runs.size).toBe(0);
    }
    const h = harness(settingsOf([{ name: 'app', baseUrl: BASE }]));
    await h.runner.tick();
    await h.runner.tick();
    expect(h.calls).toEqual([]);
    expect(h.graph.runs.size).toBe(0);
    expect(h.logs.filter((l) => l.includes('names no browser server'))).toHaveLength(1);
  });

  it('connects again to a server that is still starting', async () => {
    let tries = 0;
    const h = harness(settingsOf([APP]), {
      async connect() { if (++tries < 3) throw new Error('connect ECONNREFUSED'); return { open: async (u) => page(new URL(u).pathname), act: async () => page('/'), close: async () => undefined }; },
    });
    await h.runner.tick();
    expect(tries).toBe(3);
    expect(h.graph.runs.get('app')).toMatchObject({ stopped: 'frontier', visits: 2 });
  });

  it('ends the run failed, with its reason, when no browser driver plugin is set or the server cannot start', async () => {
    const none = harness(settingsOf([APP]), { connect: async () => undefined });
    await none.runner.tick();
    expect(none.kept).toEqual([]);
    expect(none.calls).toContain('server stopped');
    expect(none.graph.runs.get('app')).toMatchObject({ stopped: 'failed', visits: 0, problem: expect.stringContaining('no playwright browser driver') });

    const down = harness(settingsOf([APP]), { startServer: async () => { throw new Error('template browser is not ready now'); } });
    await down.runner.tick();
    expect(down.graph.runs.get('app')).toMatchObject({ stopped: 'failed', problem: 'template browser is not ready now' });
    expect(down.logs.join('\n')).toContain('template browser is not ready now');
  });

  it('takes a run a stopped hopper left again only after its budget and a grace time', () => {
    const s = settingsOf([APP]), t = s.targets[0]!;
    const left: UiAuditRun = { target: 'app', holder: 'gone', startedAt: T0.toISOString() };
    expect(runDue(s, t, left, new Date(T0.getTime() + 60 * 60_000))).toBe(true);
    expect(runDue(s, t, left, new Date(T0.getTime() + 5 * 60_000))).toBe(false);
    expect(runDue(s, t, { ...left, endedAt: T0.toISOString() }, new Date(T0.getTime() + 29 * 60_000))).toBe(false);
    expect(runDue(s, t, undefined, T0)).toBe(true);
  });

  it('stops the slice that runs, and its server, when the hopper stops', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => { release = r; });
    const h = harness(settingsOf([APP]), {
      async connect(_b, _e, signal) {
        signal?.addEventListener('abort', () => release());
        return { open: async () => { await held; throw new Error('the browser session is closed'); }, act: async () => page('/'), close: async () => undefined };
      },
    });
    const ticking = h.runner.tick();
    await new Promise((r) => setTimeout(r, 10));
    await h.runner.stop();
    await ticking;
    expect(h.calls).toContain('server stopped');
    expect(h.kept).toEqual([]);
  });

  it('logs in to a target with a login before the explorer walks; with no login read, starts no server (part 9)', async () => {
    const LOGIN = { ...APP, login: { vaultItem: 'APP_LOGIN' } };
    const form = [
      { selector: 'form#in', kind: 'form' as const, name: 'in', method: 'post', enabled: true },
      { selector: '#pw', kind: 'input' as const, type: 'password', name: 'Password', enabled: true },
    ];
    const calls: string[] = [];
    const driver: BrowserDriver = {
      async open(url) { calls.push(`open ${url}`); return new URL(url).pathname === '/login' ? { ...page('/'), url, elements: form } : page(new URL(url).pathname); },
      async act(a) { calls.push(`${a.verb} ${a.selector}`); return page('/jobs'); },
      async fillSecret(selector, value) { calls.push(`fillSecret ${selector} ${value === 'pw-1' ? 'the password' : 'another value'}`); },
      async close() { calls.push('close'); },
    };
    const asked: string[] = [];
    const h = harness(settingsOf([LOGIN]), { connect: async () => driver, async login(t) { asked.push(t.name); return { value: '{"password":"pw-1"}' }; } });
    await h.runner.tick();
    expect(asked).toEqual(['app']);
    expect(calls.slice(0, 4)).toEqual([`open ${BASE}/login`, 'fillSecret #pw the password', 'submit form#in', `open ${BASE}`]);
    expect(h.graph.runs.get('app')).toMatchObject({ stopped: 'frontier' });
    expect(JSON.stringify(h.kept)).not.toContain('pw-1');

    const refused = harness(settingsOf([LOGIN]), { login: async () => ({ refused: 'target app has no login grant' }) });
    await refused.runner.tick();
    expect(refused.calls).toEqual([]);
    expect(refused.graph.runs.get('app')).toMatchObject({ stopped: 'failed', problem: 'its login APP_LOGIN: target app has no login grant' });
    const none = harness(settingsOf([LOGIN]));
    await none.runner.tick();
    expect(none.graph.runs.get('app')).toMatchObject({ stopped: 'failed', problem: expect.stringContaining('reads no login') });

    const bad = harness(settingsOf([LOGIN]), { login: async () => ({ value: 'pw-1' }) });
    await bad.runner.tick();
    expect(bad.graph.runs.get('app')?.problem).toMatch(/^its login app\/login: /);
    expect(bad.graph.runs.get('app')?.problem).not.toContain('pw-1');
  });
});
