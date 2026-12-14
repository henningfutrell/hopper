// @vitest-environment happy-dom
// A job's token use on its job view (issue #2302), the panel rendered against a fake of GET /api/jobs/:id/tokens: its
// totals and estimated cost, then one row per model, then its waste signals (part 4). A job with no session read says so.
// Issue #3321: its own calls and the supporting calls made for it, apart and together, each listed; a call of unknown use says so.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Job } from '../../src/domain/types.ts';
import type { JobTokenView } from '../../src/domain/token-usage.ts';

const totals = { turns: 12, input: 1500, output: 25_000, cacheRead: 2_400_000, cacheWrite: 180_000, costUsd: 2.5, costKnown: true, cost: { equivalentUsd: 2.5, billedUsd: 0, costKnown: true, unpricedTokens: 0 } };
const VIEW: JobTokenView = {
  jobId: 'j1', total: totals, sessions: 1, machines: ['m1'], accounts: ['someone@example.com'], billingModes: ['subscription'], first: '2026-10-21T08:00:00.000Z', last: '2026-10-21T09:00:00.000Z',
  models: [{ model: 'claude-opus-5-5', ...totals, costUsd: 2.4 }, { model: 'claude-haiku-4-5', ...totals, turns: 2, costUsd: 0.1 }],
};
const WASTEFUL: JobTokenView = { ...VIEW, total: { ...totals, failedTests: 6 }, waste: [{ kind: 'failing_tests', why: '6 test runs failed.' }, { kind: 'resume_loop', why: 'Started 7 times: it resumed or started again many times.' }] };
const NONE: JobTokenView = { jobId: 'j1', total: { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, costKnown: true, cost: { equivalentUsd: 0, billedUsd: 0, costKnown: true, unpricedTokens: 0 } }, sessions: 0, models: [], machines: [], accounts: [], billingModes: [] };
const job = { id: 'j1', status: 'finished', spec: { executor: 'herdr-claude', payload: {} } } as Job;
const ROUTED = { ...job, spec: { ...job.spec, modelRoute: {
  choice: 'strong', model: 'opus', rule: 'escalated', why: 'Escalated: the cheap model\'s job j0 failed, so this job runs on the strong model.',
  size: 'small', kind: 'code', risk: 'low', budget: { jobTokens: 0, jobCostUsd: 10 }, escalated: { from: 'cheap', jobId: 'j0' },
} } } as Job;

let root: Root | undefined;

async function boot(view: JobTokenView, of: Job = job) {
  localStorage.setItem('jh_session', 'a'.repeat(64));
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (input: string) => json(String(input) === '/api/jobs/j1/tokens' ? view : {})));
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  // Imported by a path in a variable: the UI's modules are typed by the UI's own tsconfig, not this one.
  const store = '../../ui/src/store/index.ts';
  const path = '../../ui/src/views/job-tokens.tsx';
  const { useHopper } = (await import(store)) as { useHopper: { setState(s: unknown): void } };
  useHopper.setState({ authed: true, user: { role: 'viewer', realm: 'local', name: 'someone' } });
  const { JobTokens } = (await import(path)) as { JobTokens: (p: { job: Job }) => ReturnType<typeof createElement> };
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(JobTokens, { job: of })); });
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const text = (slot: string) => document.querySelector(`[data-slot="${slot}"]`)?.textContent ?? '';

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('a job\'s token use on its job view', () => {
  it('shows its totals and estimated cost, then each model', async () => {
    await boot(VIEW);
    expect(text('job-tokens-total')).toContain('$2.50');
    expect(text('job-tokens-total')).toContain('12 turns');
    expect(text('job-tokens-total')).toContain('2.4M cache read');
    const models = [...document.querySelectorAll('[data-slot="job-tokens-model"]')].map((r) => r.textContent ?? '');
    expect(models).toHaveLength(2);
    expect(models[0]).toContain('claude-opus-5-5');
    expect(models[0]).toContain('$2.40');
  });

  it('calls a subscription\'s cost a list-price equivalent, never billed, and says the billing mode (issue #3021)', async () => {
    await boot(VIEW);
    expect(text('job-tokens-total')).toContain('$2.50 list-price equivalent');
    expect(text('job-tokens-total')).not.toContain('billed');
    expect(text('job-tokens-billing')).toBe('Billing: subscription (seat fee, tokens not billed)');
  });

  it('says the billed cost of a usage-based account first, and the tokens with no price', async () => {
    await boot({ ...VIEW, billingModes: ['usage-based'], total: { ...totals, costKnown: false, cost: { equivalentUsd: 2.5, billedUsd: 2.5, costKnown: false, unpricedTokens: 12_000 } } });
    expect(text('job-tokens-total')).toContain('$2.50 billed · ~$2.50 list-price equivalent · 12k tokens with no price');
    expect(text('job-tokens-billing')).toBe('Billing: usage-based (tokens billed)');
  });

  it('says who and what its spend is attributed to: user, project, harness and tags (issue #3021 part 2)', async () => {
    await boot({ ...VIEW, attribution: { user: 'ada@example.com', project: 'storefront', projectFrom: 'rule', tags: { team: 'web', environment: 'prod' } } });
    expect(text('job-tokens-attribution')).toBe('Project: storefront · User: ada@example.com · Harness: herdr-claude · team: web, environment: prod');
  });

  it('says unattributed work so', async () => {
    await boot({ ...VIEW, attribution: { user: '(unattributed)', project: '(unattributed)', projectFrom: 'none', tags: {} } });
    expect(text('job-tokens-attribution')).toBe('Project: unattributed · User: unattributed · Harness: herdr-claude');
  });

  it('shows no waste signal for a job that has none', async () => {
    await boot(VIEW);
    expect(document.querySelectorAll('[data-slot="job-tokens-waste"]')).toHaveLength(0);
  });

  it('shows its failed test runs and each waste signal with why (part 4)', async () => {
    await boot(WASTEFUL);
    expect(text('job-tokens-total')).toContain('6 failed test runs');
    const waste = [...document.querySelectorAll('[data-slot="job-tokens-waste"]')].map((r) => r.textContent ?? '');
    expect(waste).toEqual(['Failing tests: 6 test runs failed.', 'Resume loop: Started 7 times: it resumed or started again many times.']);
  });

  it('shows the model routing chose, why, and its budget against its spend (issue #2848)', async () => {
    await boot(VIEW, ROUTED);
    expect(text('job-model-route')).toBe('Strong model: opus · escalated from the cheap model');
    expect(text('job-model-why')).toBe('Escalated: the cheap model\'s job j0 failed, so this job runs on the strong model.');
    expect(text('job-model-budget')).toBe('Budget: $2.50 of $10.00 spent');
  });

  it('shows no model line for a job model routing did not route', async () => {
    await boot(VIEW);
    expect(document.querySelector('[data-slot="job-model-route"]')).toBeNull();
  });

  it('shows a person\'s job budget against its spend, and a form to set it while the job has not ended (part 2)', async () => {
    const running = { ...job, status: 'running', jobBudget: { jobTokens: 0, jobCostUsd: 12, at: '2026-10-21T08:00:00.000Z', by: 'ada' } } as Job;
    await boot(VIEW, running);
    expect(text('job-own-budget')).toBe('Job budget: $2.50 of $12.00 spent, set by ada');
    expect(document.querySelector('[data-slot="job-budget-form"]')).not.toBeNull();
    expect((document.querySelector('[aria-label="US dollars"]') as HTMLInputElement).value).toBe('12');
  });

  it('shows no job budget form for a job that ended', async () => {
    await boot(VIEW);
    expect(document.querySelector('[data-slot="job-budget-form"]')).toBeNull();
    expect(document.querySelector('[data-slot="job-own-budget"]')).toBeNull();
  });

  it('says so when no agent session of it was read', async () => {
    await boot(NONE);
    expect(text('job-tokens-none')).toContain('No token use read');
  });

  it('shows its own calls and the supporting calls made for it, apart and together, each listed (issue #3321)', async () => {
    const t = (input: number, costUsd: number, unknownCalls?: number) => ({ ...NONE.total, input, costUsd, cost: { ...NONE.total.cost, equivalentUsd: costUsd }, ...(unknownCalls ? { unknownCalls } : {}) });
    await boot({ ...VIEW, calls: {
      own: t(1500, 2.5), together: t(2500, 2.9, 1),
      supporting: { ...t(1000, 0.4, 1), calls: [
        { id: 'c1', caller: 'questions:first', model: 'claude-opus-5-5', at: '2026-10-21T09:00:00.000Z', tokens: 1000, costUsd: 0.4 },
        { id: 'c2', caller: 'jev:question-risk', model: 'jev', at: '2026-10-21T09:00:00.000Z', tokens: 0, unknown: true },
      ] },
    } });
    expect(text('job-calls-own')).toBe('Its own calls: $2.50 · 1.5k tokens');
    expect(text('job-calls-supporting')).toBe('Supporting calls made for it: $0.40 · 1.0k tokens · 1 call with unknown use');
    expect(text('job-calls-together')).toBe('Together: $2.90 · 2.5k tokens · 1 call with unknown use');
    expect([...document.querySelectorAll('[data-slot="job-calls-line"]')].map((r) => r.textContent)).toEqual(['questions:first · claude-opus-5-5 · $0.40 · 1.0k tokens', 'jev:question-risk · jev · unknown']);
  });

  it('says a helper run\'s own run is its helper\'s supporting calls, and shows no calls for a job with none', async () => {
    await boot({ ...VIEW, calls: { own: VIEW.total, together: VIEW.total, supporting: { ...NONE.total, calls: [] }, helper: 'room-watcher' } });
    expect(text('job-calls-own')).toContain('Its own run (supporting calls of room-watcher)');
    await act(async () => root?.unmount());
    await boot({ ...VIEW, calls: { own: VIEW.total, together: VIEW.total, supporting: { ...NONE.total, calls: [] } } });
    expect(document.querySelector('[data-slot="job-calls"]')).toBeNull();
  });
});
