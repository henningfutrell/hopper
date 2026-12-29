// @vitest-environment happy-dom
// Issue #3022 part 2: the Financials view, the Tokens tab of Usage (#usage/tokens, issue #3501 part 2), and its Dashboard panel, rendered against a
// fake of GET /api/usage/financials and GET /api/usage/tokens. The view picks a range and a group, sorts and filters the
// rows, shows the forecast's and the tokens per merged pull request's inputs on hover, drills down from a row to its jobs
// (each linked to its job view, which holds its Tokens panel) and exports CSV or JSON. The panel shows this month's tokens
// so far, their change, the forecast and the top repositories. Every figure is a token count.
//
// Feature: the Financials view
//   Scenario: the model sorts, filters and words the rows, the forecast and the tokens per merged pull request
//   Scenario: the view reads this month by repository and shows the total, its change and forecast, and the rows
//   Scenario: a group, a range or custom dates read again; the chart stacks the range's days
//   Scenario: a column header sorts the rows, and the filter keeps the rows whose key holds its text
//   Scenario: a row drills down to its jobs, each linked to its job view
//   Scenario: Export CSV and Export JSON read the same query as a file
//   Scenario: the Dashboard panel shows this month so far and links to the view
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FinancialRow, FinancialsView, Forecast, UnitTokens } from '../../src/domain/financials.ts';
import type { BudgetUse } from '../../src/domain/financials-budgets.ts';
import { DEFAULT_FINANCIALS_SETTINGS } from '../../src/domain/financials-settings.ts';

const totals = (input: number) => ({ turns: 1, input, output: 0, cacheRead: input, cacheWrite: 0 });
const forecast = (usedTokens: number): Forecast => ({ method: 'run_rate', usedTokens, elapsedDays: 2, days: 31, forecastTokens: (usedTokens / 2) * 31 });
const row = (key: string, tokens: number, extra: Partial<FinancialRow> = {}): FinancialRow => ({
  key, ...totals(tokens / 2), jobs: 1, tokens, share: 0, previousTokens: 0, cacheReadRatio: 0.5, forecast: forecast(tokens), ...extra,
});
const UNIT: UnitTokens = { key: 'all', count: 3, mean: 1_200_000, median: 800_000, worstDecile: 2_500_000 };
const VIEW: FinancialsView = {
  range: { range: 'month', from: '2026-12-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z', days: 31, previous: { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', days: 30 } },
  by: 'repo',
  total: { ...totals(4000), tokens: 8000, previousTokens: 4000, change: 1, forecast: forecast(8000) },
  rows: [row('o/a', 6000, { share: 0.75, previousTokens: 2000, change: 2 }), row('o/b', 2000, { share: 0.25, jobs: 2 })],
  tiers: [row('strong', 6000, { share: 0.75 }), row('cheap', 2000, { share: 0.25 })],
  unitTokens: { all: UNIT, rows: [{ ...UNIT, key: 'o/a' }] },
  oversized: [{ jobId: 'j9', title: 'small fix', repo: 'o/a', tokens: 4000 }],
  cacheShifts: [{ key: 'o/b', cacheReadRatio: 0.1, previousCacheReadRatio: 0.6, why: 'The cache answered 10% of the input, against 60% in the period before.' }],
  budgets: [
    { cap: 'repoMonthTokens', window: 'month', key: 'o/a', repo: 'o/a', period: '2026-12', limit: 2000, used: 3000, share: 1.5, reached: true, forecast: { method: 'run_rate', used: 3000, elapsedDays: 2, days: 31, forecastUsed: 46_500 } },
    { cap: 'jobTokens', window: 'job', key: 'j1', title: 'first job', repo: 'o/a', limit: 1_000_000, used: 400_000, share: 0.4, reached: false },
  ],
  settings: DEFAULT_FINANCIALS_SETTINGS,
  reasoning: {
    metered: true, thresholds: { riseFactor: 2, minShare: 0.1, minTokens: 100_000 },
    rows: [
      { model: 'gpt-5', calls: 4, output: 200_000, reasoning: 100_000, share: 0.5, previousCalls: 3, previousOutput: 200_000, previousReasoning: 20_000, previousShare: 0.1 },
      { model: 'claude-opus-5-5', calls: 2, output: 50_000, reasoning: 0, share: 0, previousCalls: 0, previousOutput: 0, previousReasoning: 0 },
    ],
    shifts: [{ model: 'gpt-5', share: 0.5, previousShare: 0.1, why: 'Reasoning was 50% of the output, against 10% in the period before. Look for a model, harness or hopper update between the two periods.' }],
  },
  workUnits: [
    { name: 'Reports', outcome: 'job_finished', kinds: ['research'], count: 2, tokens: 6000, spread: { count: 2, mean: 3000, median: 3000, worstDecile: 4000 } },
    { name: 'Issues closed', outcome: 'issue_closed', kinds: [], count: 0, tokens: 0 },
  ],
};
const DRILL: FinancialsView = { ...VIEW, jobs: [{ jobId: 'j1', title: 'first job', repo: 'o/a', ...totals(2000), tokens: 4000 }, { jobId: 'j2', ...totals(1000), tokens: 2000 }] };
const TOKENS = { by: 'day', total: totals(4000), groups: [{ key: '2026-12-02', jobs: 1, ...totals(4000), parts: [{ key: 'o/a', jobs: 1, ...totals(3000) }, { key: 'o/b', jobs: 1, ...totals(1000) }] }], top: [], waste: [], perMerged: { pullRequests: 0 } };

let calls: string[] = [];
let saved: string[] = [];
let root: Root | undefined;

function fakeDaemon() {
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  return vi.fn(async (input: string) => {
    const path = String(input);
    calls.push(path);
    const q = new URLSearchParams(path.split('?')[1] ?? '');
    if (path.startsWith('/api/usage/tokens')) return json(TOKENS);
    if (path.startsWith('/api/usage/financials') && q.get('format') === 'csv') return new Response('key,jobs\n', { status: 200, headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="financials-repo-2026-12-01.csv"' } });
    if (path.startsWith('/api/usage/financials')) return json(q.has('key') ? DRILL : { ...VIEW, by: q.get('by') ?? 'repo' });
    return json({});
  });
}

async function render(module: string, name: string) {
  calls = []; saved = [];
  localStorage.clear();
  localStorage.setItem('jh_session', 'a'.repeat(64));
  vi.stubGlobal('fetch', fakeDaemon());
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) { saved.push(this.download); };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  // Browser code, type-checked by ui/tsconfig.json: imported by path.
  const m = (await import(module)) as Record<string, () => ReturnType<typeof createElement>>;
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(m[name]!)); });
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const texts = (slot: string) => [...document.querySelectorAll(`[data-slot="${slot}"]`)].map((e) => e.textContent ?? '');
const button = (text: RegExp) => [...document.querySelectorAll('button')].find((b) => text.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
const financialsCalls = () => calls.filter((c) => c.startsWith('/api/usage/financials'));
async function click(el: HTMLElement | undefined) { await act(async () => { el!.click(); }); for (let i = 0; i < 2; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); }
async function choose(slot: string, value: string) {
  const el = document.querySelector<HTMLSelectElement>(`[data-slot="${slot}"]`)!;
  await act(async () => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); });
  for (let i = 0; i < 2; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const optionsOf = (slot: string) => [...document.querySelectorAll<HTMLOptionElement>(`[data-slot="${slot}"] option`)].map((o) => o.textContent);
async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  for (let i = 0; i < 2; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

const MODEL = '../../ui/src/model/financials.ts';
const VIEW_MODULE = '../../ui/src/views/financials.tsx';
const PANEL = '../../ui/src/views/dashboard/financials.tsx';

interface Model {
  financialsPath(q: Record<string, string | undefined>): string;
  sortRows(rows: FinancialRow[], by: string, dir: 'asc' | 'desc'): FinancialRow[];
  filterRows(rows: FinancialRow[], text: string): FinancialRow[];
  changeText(change: number | undefined): string;
  forecastTitle(f: Forecast): string;
  spreadTitle(u: UnitTokens): string;
  chartSplit(by: string): string;
  budgetText(u: BudgetUse): string;
  budgetTitle(u: BudgetUse): string | undefined;
  GROUPS: readonly string[];
}

describe('the financials model', () => {
  it('names the query in a fixed order and leaves out what is not set', async () => {
    const { financialsPath } = (await import(MODEL)) as Model;
    expect(financialsPath({ range: 'month', by: 'repo' })).toBe('/api/usage/financials?range=month&by=repo');
    expect(financialsPath({ range: 'custom', from: '2026-11-01', to: '2026-11-30', by: 'model', repo: 'o/a', key: 'claude-opus-5-5', format: 'csv' }))
      .toBe('/api/usage/financials?range=custom&from=2026-11-01&to=2026-11-30&by=model&repo=o%2Fa&key=claude-opus-5-5&format=csv');
    expect(financialsPath({ by: 'tag', tag: 'team', project: 'garden' })).toBe('/api/usage/financials?by=tag&tag=team&project=garden');
  });

  it('sorts by a column either way, a row with no value last, and filters by the key', async () => {
    const { sortRows, filterRows } = (await import(MODEL)) as Model;
    const rows = [row('o/b', 1000, { change: 0.5 }), row('o/a', 3000), row('x/c', 2000, { change: -0.5 })];
    expect(sortRows(rows, 'tokens', 'desc').map((r) => r.key)).toEqual(['o/a', 'x/c', 'o/b']);
    expect(sortRows(rows, 'key', 'asc').map((r) => r.key)).toEqual(['o/a', 'o/b', 'x/c']);
    expect(sortRows(rows, 'change', 'asc').map((r) => r.key)).toEqual(['x/c', 'o/b', 'o/a']);
    expect(sortRows(rows, 'change', 'desc').map((r) => r.key)).toEqual(['o/b', 'x/c', 'o/a']);
    expect(sortRows(rows, 'forecast', 'desc').map((r) => r.key)).toEqual(['o/a', 'x/c', 'o/b']);
    expect(filterRows(rows, ' O/ ').map((r) => r.key)).toEqual(['o/b', 'o/a']);
    expect(filterRows(rows, '')).toHaveLength(3);
  });

  it('words the change, the forecast and the tokens per merged pull request with their inputs', async () => {
    const { changeText, forecastTitle, spreadTitle } = (await import(MODEL)) as Model;
    expect([changeText(1), changeText(-0.25), changeText(0), changeText(undefined)]).toEqual(['+100%', '-25%', '0%', 'new']);
    expect(forecastTitle(forecast(8000))).toBe('Run rate: 8.0k tokens used in 2.0 of 31 days, so 124k tokens by the end of the range.');
    expect(spreadTitle(UNIT)).toBe('3 merged pull requests: mean 1.2M tokens, median 800k tokens, worst decile 2.5M tokens (the 90th percentile).');
  });

  it('groups by no price-book group, and stacks the chart by the group when the token ledger can split by it, else by model', async () => {
    const { chartSplit, GROUPS } = (await import(MODEL)) as Model;
    expect(GROUPS).not.toContain('provider');
    expect(GROUPS).not.toContain('billing_mode');
    expect(['repo', 'model', 'account', 'machine', 'tier', 'kind', 'day', 'job'].map(chartSplit)).toEqual(['repo', 'model', 'account', 'machine', 'model', 'model', 'model', 'model']);
  });
});

describe('the budget view (part 3)', () => {
  it('words each token cap against its tokens, and a month cap\'s forecast with its inputs', async () => {
    const { budgetText, budgetTitle } = (await import(MODEL)) as Model;
    expect(VIEW.budgets.map((b) => budgetText(b))).toEqual([
      'o/a, this month (2026-12): 3.0k of 2.0k tokens (150%), reached',
      'first job, this run: 400k of 1.0M tokens (40%)',
    ]);
    expect(budgetTitle(VIEW.budgets[0]!)).toBe('Run rate: 3.0k tokens used in 2.0 of 31 days, so 47k tokens by the end of the month.');
    expect(budgetTitle(VIEW.budgets[1]!)).toBeUndefined();
  });

  it('words a month cap per project (part 10) by its project', async () => {
    const { budgetText } = (await import(MODEL)) as Model;
    const u: BudgetUse = { cap: 'projectMonthTokens', window: 'month', key: 'shed', project: 'shed', period: '2026-12', limit: 1000, used: 400, share: 0.4, reached: false };
    expect(budgetText(u)).toBe('Project shed, this month (2026-12): 400 of 1.0k tokens (40%)');
  });

  it('the view lists each budget, the reached ones marked, a job\'s linked to its job view', async () => {
    await render(VIEW_MODULE, 'Financials');
    expect(texts('financials-budget')).toEqual(['o/a, this month (2026-12): 3.0k of 2.0k tokens (150%), reached', 'first job, this run: 400k of 1.0M tokens (40%)']);
    expect(document.querySelector('[data-slot="financials-budget"]')!.getAttribute('data-reached')).toBe('true');
    expect(document.querySelector('[data-slot="financials-budget"]')!.getAttribute('title')).toBe('Run rate: 3.0k tokens used in 2.0 of 31 days, so 47k tokens by the end of the month.');
    expect(document.querySelectorAll<HTMLAnchorElement>('[data-slot="financials-budget"] a')[0]!.getAttribute('href')).toBe('#job/j1');
  });
});

describe('the Financials view', () => {
  it('reads this month by repository and shows the total, its change and forecast, the rows and the other tables, in tokens', async () => {
    await render(VIEW_MODULE, 'Financials');
    // The first read leaves the range to the default of the financials settings (part 4); the daemon answers it.
    expect(financialsCalls()).toEqual(['/api/usage/financials?by=repo']);
    expect(calls).toContain('/api/usage/tokens?by=day&split=repo&since=2026-12-01');
    expect(texts('financials-total')[0]).toContain('8.0k tokens');
    expect(document.body.textContent).not.toMatch(/\$\d/);
    expect(texts('financials-change')).toEqual(['+100% against 4.0k tokens in the period before']);
    expect(document.querySelector('[data-slot="financials-forecast"]')!.getAttribute('title')).toBe('Run rate: 8.0k tokens used in 2.0 of 31 days, so 124k tokens by the end of the range.');
    expect(texts('financials-row-key')).toEqual(['o/a', 'o/b']);
    // Issue #3501 part 2: each row also shows the counts the logs report, the failed test runs too.
    const head = [...document.querySelector('[data-slot="financials-row"]')!.closest('table')!.querySelectorAll('thead th')].map((h) => h.textContent);
    expect(head.slice(-6)).toEqual(['Turns', 'Input', 'Output', 'Cache read', 'Cache write', 'Failed test runs']);
    expect([...document.querySelectorAll('[data-slot="financials-row"]')[0]!.querySelectorAll('td')].slice(-6).map((c) => c.textContent)).toEqual(['1', '3.0k', '0', '3.0k', '0', '0']);
    expect(texts('financials-tier').map((t) => t.split(' ')[0])).toEqual(['strong6.0k', 'cheap2.0k']);
    expect(document.querySelector('[data-slot="financials-unit-all"]')!.getAttribute('title')).toBe(
      '3 merged pull requests: mean 1.2M tokens, median 800k tokens, worst decile 2.5M tokens (the 90th percentile).');
    expect(texts('financials-oversized')).toEqual(['small fix · o/a · 4.0k tokens']);
    expect(document.querySelector<HTMLAnchorElement>('[data-slot="financials-oversized"] a')!.getAttribute('href')).toBe('#job/j9');
    expect(texts('financials-cache-shift')).toEqual(['o/b: The cache answered 10% of the input, against 60% in the period before.']);
    expect(texts('financials-chart-stack')).toEqual(['o/a', 'o/b']);
    // No routing savings and no seat value: the hopper keeps no price.
    expect(document.querySelector('[data-slot="financials-routing-total"]')).toBeNull();
    expect(document.querySelector('[data-slot="financials-seat"]')).toBeNull();
  });

  it('shows the reasoning share per model against the period before, a sharp rise flagged with its inputs on hover (part 7)', async () => {
    await render(VIEW_MODULE, 'Financials');
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="financials-reasoning"]')];
    expect(rows.map((r) => r.dataset.shift)).toEqual(['true', 'false']);
    expect(rows[0]!.textContent).toBe('gpt-5: 50% of the output was reasoning, against 10% in the period before · rose sharply');
    expect(rows[0]!.title).toBe('4 calls: 100,000 reasoning of 200,000 output tokens. The period before: 3 calls, 20,000 of 200,000. A shift: at least 2 times the share before, at least 10%, over at least 100,000 output tokens in each period.');
    expect(rows[1]!.textContent).toBe('claude-opus-5-5: 0% of the output was reasoning, no output in the period before');
    expect(texts('financials-reasoning-shift')).toEqual(['gpt-5: Reasoning was 50% of the output, against 10% in the period before. Look for a model, harness or hopper update between the two periods.']);
  });

  it('shows each work unit an admin named, its tokens per unit, with its inputs on hover (part 11)', async () => {
    await render(VIEW_MODULE, 'Financials');
    const units = [...document.querySelectorAll<HTMLElement>('[data-slot="financials-work-unit"]')];
    expect(units.map((u) => u.textContent)).toEqual(['Reports: median 3.0k tokens per unit · worst decile 4.0k tokens · 2 done, 6.0k tokens in all', 'Issues closed: none done in this range']);
    expect(units[0]!.title).toMatch(/^A job finished, by jobs of the kinds research\. 2 done: mean 3\.0k tokens/);
  });

  it('a group, a range or custom dates, each one select (issue #3501 part 2), read again', async () => {
    await render(VIEW_MODULE, 'Financials');
    await choose('financials-group', 'model');
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?by=model');
    await choose('financials-range', 'week');
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?range=week&by=model');
    await choose('financials-range', 'custom');
    await type(document.querySelector<HTMLInputElement>('[data-slot="financials-from"]')!, '2026-11-01');
    await type(document.querySelector<HTMLInputElement>('[data-slot="financials-to"]')!, '2026-11-30');
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?range=custom&from=2026-11-01&to=2026-11-30&by=model');
  });

  it('a tag group reads the tag key picked (part 5)', async () => {
    await render(VIEW_MODULE, 'Financials');
    await choose('financials-group', 'tag');
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?by=tag&tag=team');
    await choose('financials-tag', 'cost_center');
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?by=tag&tag=cost_center');
    await choose('financials-group', 'project');
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?by=project');
    expect(optionsOf('financials-group')).not.toContain('Billing mode');
    expect(optionsOf('financials-group')).not.toContain('Provider');
  });

  it('a column header sorts the rows, and the filter keeps the rows whose key holds its text', async () => {
    await render(VIEW_MODULE, 'Financials');
    await click(button(/^Jobs/));
    expect(texts('financials-row-key')).toEqual(['o/b', 'o/a']);
    await click(button(/^Jobs/));
    expect(texts('financials-row-key')).toEqual(['o/a', 'o/b']);
    await type(document.querySelector<HTMLInputElement>('[data-slot="financials-filter"]')!, 'o/b');
    expect(texts('financials-row-key')).toEqual(['o/b']);
  });

  it('a row drills down to its jobs, each linked to its job view', async () => {
    await render(VIEW_MODULE, 'Financials');
    await click(document.querySelector<HTMLButtonElement>('[data-slot="financials-row-key"]')!);
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?by=repo&key=o%2Fa');
    const links = [...document.querySelectorAll<HTMLAnchorElement>('[data-slot="financials-drill-job"] a')];
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['first job', '#job/j1'], ['j2', '#job/j2']]);
    expect(texts('financials-drill-job')[0]).toBe('first job · 4.0k tokens · o/a');
  });

  it('Export CSV and Export JSON read the same query as a file', async () => {
    await render(VIEW_MODULE, 'Financials');
    await click(button(/^Export CSV$/));
    await click(button(/^Export JSON$/));
    expect(financialsCalls().slice(-2)).toEqual(['/api/usage/financials?by=repo&format=csv', '/api/usage/financials?by=repo&format=json']);
    expect(saved).toEqual(['financials-repo-2026-12-01.csv', 'financials-repo.json']);
  });
});

describe('the Dashboard\'s Financials panel', () => {
  it('shows this month\'s tokens so far, their change, the forecast and the top repositories, and links to the view', async () => {
    await render(PANEL, 'FinancialsPanel');
    expect(financialsCalls()).toEqual(['/api/usage/financials?range=month&by=repo']);
    expect(texts('financials-panel-total')).toEqual(['8.0k tokens so far · +100% against 4.0k tokens last month']);
    expect(document.querySelector('[data-slot="financials-panel-forecast"]')!.getAttribute('title')).toBe('Run rate: 8.0k tokens used in 2.0 of 31 days, so 124k tokens by the end of the range.');
    expect(texts('financials-panel-row')).toEqual(['o/a6.0k tokens75%', 'o/b2.0k tokens25%']);
    expect(document.querySelector('[data-slot="financials-panel-seats"]')).toBeNull();
    expect(document.querySelector<HTMLAnchorElement>('[data-slot="financials-panel-open"]')!.getAttribute('href')).toBe('#usage/tokens');
  });
});
