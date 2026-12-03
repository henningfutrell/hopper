// @vitest-environment happy-dom
// A job's model calls on its job view (issue #3019, part 3), the panel rendered against a fake of GET /api/jobs/:id/usage:
// one row per call, the model asked for next to the models that ran, and an unmetered job said so, not shown as zero.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Job } from '../../src/domain/types.ts';
import type { UsageEvent } from '../../src/domain/usage-events.ts';

const job = { id: 'j1', status: 'finished', spec: { executor: 'herdr-claude', payload: {} } } as Job;
const call = (id: string, model: string): UsageEvent => ({ id, jobId: 'j1', session: 's1', harness: 'claude-code', source: 'log', readAt: '2026-12-02T10:00:00.000Z', at: '2026-12-02T09:30:00.000Z', model, input: 10, output: 20, cacheRead: 3000, cacheWrite: 0, costUsd: 0.001 });
const METERED = { events: [call('r2', 'claude-haiku-4-5'), call('r1', 'claude-opus-5-5')], metering: { metered: true, harness: 'claude-code', sources: ['log'] }, routing: { requested: 'claude-opus-5-5', served: ['claude-haiku-4-5', 'claude-opus-5-5'], differs: true } };
const UNMETERED = { events: [], metering: { metered: false, why: 'no harness adapter reads the test executor yet' }, routing: { served: [], differs: false } };

let root: Root | undefined;

async function boot(view: unknown) {
  localStorage.setItem('jh_session', 'a'.repeat(64));
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (input: string) => json(String(input) === '/api/jobs/j1/usage' ? view : {})));
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  const store = '../../ui/src/store/index.ts';
  const path = '../../ui/src/views/job-usage-events.tsx';
  const { useHopper } = (await import(store)) as { useHopper: { setState(s: unknown): void } };
  useHopper.setState({ authed: true, user: { role: 'viewer', realm: 'local', name: 'someone' } });
  const { JobUsageEvents } = (await import(path)) as { JobUsageEvents: (p: { job: Job }) => ReturnType<typeof createElement> };
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(JobUsageEvents, { job })); });
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const text = (slot: string) => document.querySelector(`[data-slot="${slot}"]`)?.textContent ?? '';

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('a job\'s model calls on its job view', () => {
  it('shows one row per call, and flags a model that ran but was not asked for', async () => {
    await boot(METERED);
    expect(text('job-usage-metering')).toBe('Read from Claude Code\'s session log.');
    expect(text('job-usage-routing')).toContain('a model ran that was not asked for');
    const rows = [...document.querySelectorAll('[data-slot="job-usage-event"]')].map((r) => r.textContent ?? '');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('claude-haiku-4-5');
    expect(rows[0]).toContain('3.0k cache read');
  });

  it('says an unmetered job\'s use is not known, and shows no rows', async () => {
    await boot(UNMETERED);
    expect(text('job-usage-metering')).toBe('Unmetered: no harness adapter reads the test executor yet. Its use is not known; it is not zero.');
    expect(document.querySelectorAll('[data-slot="job-usage-event"]')).toHaveLength(0);
  });

  it('shows nothing when the read answers no usage', async () => {
    await boot({});
    expect(document.querySelector('[data-slot="job-usage-metering"]')).toBeNull();
  });
});
