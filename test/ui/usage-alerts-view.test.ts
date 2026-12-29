// @vitest-environment happy-dom
// Issue #3023 part 4: the Alerts panel (on the job view and on the Financials view) and Settings → Usage alerts, rendered
// against a fake of GET /api/usage/alerts, GET /api/usage-alerts/rules and their POSTs.
//
// Feature: usage alerts in the UI
//   Scenario: the job's Alerts panel lists its alerts, open first, and hides when it has none
//   Scenario: Acknowledge and Snooze send the act and show the answer
//   Scenario: Usage's Open alerts groups the alerts that wait on a person by rule, and acts on all of a group (issue #3501)
//   Scenario: Usage's Open alerts says so when no alert is open (issue #3501)
//   Scenario: Settings lists the rules as a table, one row each, finds them by a search, and saves the JSON (issue #3501)
//   Scenario: Preview shows what the edited rules would have raised, and saves nothing (part 5)
//   Scenario: Edit opens one rule's fields; the form edits it, removes one and adds one, and the JSON and the save follow it (part 33, issue #3501)
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UsageAlert } from '../../src/domain/usage-alerts.ts';
import { DEFAULT_USAGE_ALERTS } from '../../src/domain/usage-alerts.ts';

const alert = (id: string, extra: Partial<UsageAlert> = {}): UsageAlert => ({
  id, rule: 'runaway-calls', kind: 'runaway', severity: 'warning', metric: 'calls', windowMinutes: 10, action: 'notify', subject: 'job:j1', jobId: 'j1',
  period: '', threshold: 200, used: 240, cap: 200, unit: 'calls', base: 'b', key: `k${id}`, text: `Alert ${id}.`, raisedAt: '2026-12-02T11:30:00.000Z', ...extra,
});

let alerts: UsageAlert[] = [];
let calls: { path: string; method: string; body?: unknown }[] = [];
let root: Root | undefined;

function fakeDaemon() {
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  return vi.fn(async (input: string, init?: RequestInit) => {
    const path = String(input), method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ path, method, ...(body ? { body } : {}) });
    if (path.startsWith('/api/usage/alerts')) return json({ alerts });
    if (path === '/api/usage-alerts/rules') return json(DEFAULT_USAGE_ALERTS);
    if (path === '/ui/api/usage-alerts/rules') return json(body);
    if (path === '/ui/api/usage-alerts/preview') {
      return json({ from: '2026-11-02T12:00:00.000Z', to: '2026-12-02T12:00:00.000Z', truncated: false, rules: [
        { rule: 'budget', kind: 'budget', previewed: false, why: 'A budget rule is not previewed.', raised: 0, alerts: [] },
        { rule: 'spike-tokens', kind: 'spike', previewed: true, raised: 2, alerts: [{ raisedAt: '2026-12-01T09:00:00.000Z', subject: 'all', threshold: 3, used: 9, cap: 3, unit: 'tokens', text: 'A spike.' }] },
      ] });
    }
    const m = /^\/ui\/api\/usage-alerts\/(.+)$/.exec(path);
    if (m) {
      const a = alerts.find((x) => x.id === m[1])!;
      return json(body?.action === 'acknowledge' ? { ...a, acknowledgedAt: '2026-12-02T11:45:00.000Z', acknowledgedBy: 'ada' } : { ...a, snoozedUntil: '2099-01-01T00:00:00.000Z' });
    }
    return json({});
  });
}

async function render(module: string, name: string, props: Record<string, unknown> = {}, signedIn = false) {
  calls = [];
  localStorage.clear();
  localStorage.setItem('jh_session', 'a'.repeat(64));
  vi.stubGlobal('fetch', fakeDaemon());
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  // Browser code, type-checked by ui/tsconfig.json: imported by path.
  const m = (await import(module)) as Record<string, (p: Record<string, unknown>) => ReturnType<typeof createElement>>;
  // The shared reads (store/polled.ts) read only once signed in.
  if (signedIn) ((await import(STORE)) as { useHopper: { setState: (s: object) => void } }).useHopper.setState({ authed: true });
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(m[name]!, props)); });
  await settle();
}

const settle = async () => { for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const texts = (slot: string) => [...document.querySelectorAll(`[data-slot="${slot}"]`)].map((e) => e.textContent ?? '');
const button = (text: RegExp, within: ParentNode = document) => [...within.querySelectorAll('button')].find((b) => text.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
const click = async (b: HTMLButtonElement | undefined) => { expect(b).toBeDefined(); await act(async () => { b!.click(); }); await settle(); };

afterEach(() => { act(() => root?.unmount()); root = undefined; vi.unstubAllGlobals(); });

const VIEW = '../../ui/src/views/usage-alerts.tsx';
const STORE = '../../ui/src/store/index.ts';

describe('the Alerts panel (issue #3023 part 4)', () => {
  it('lists a job\'s alerts, open first, each with its state, and hides when the job has none', async () => {
    alerts = [alert('gone', { clearedAt: '2026-12-02T11:50:00.000Z', cleared: 'under', raisedAt: '2026-12-02T11:40:00.000Z' }), alert('a1')];
    await render(VIEW, 'JobUsageAlerts', { jobId: 'j1' });
    expect(calls[0]).toMatchObject({ path: '/api/usage/alerts?state=all&job=j1&limit=50', method: 'GET' });
    expect(texts('usage-alert-text')).toEqual(['Alert a1.', 'Alert gone.']);
    expect(texts('usage-alert-state')[1]).toBe('Cleared 2026-12-02 11:50 UTC: the numbers went back under the rule');
    alerts = [];
    await render(VIEW, 'JobUsageAlerts', { jobId: 'j1' });
    expect(document.querySelector('[data-slot="usage-alerts"]')).toBeNull();
  });

  it('acknowledges and snoozes an open alert, and shows the answer', async () => {
    alerts = [alert('a1')];
    await render(VIEW, 'JobUsageAlerts', { jobId: 'j1' });
    await click(button(/^Acknowledge$/));
    expect(calls.at(-1)).toMatchObject({ path: '/ui/api/usage-alerts/a1', method: 'POST', body: { action: 'acknowledge' } });
    expect(texts('usage-alert-state')[0]).toContain('acknowledged by ada');
    expect(button(/^Acknowledge$/)).toBeUndefined();
    await click(button(/^Snooze 1 day$/));
    expect(calls.at(-1)).toMatchObject({ path: '/ui/api/usage-alerts/a1', method: 'POST', body: { action: 'snooze', minutes: 1440 } });
    expect(texts('usage-alert-state')[0]).toContain('snoozed until 2099-01-01 00:00 UTC');
  });

});

describe('Open alerts on Usage (issue #3501)', () => {
  it('groups the alerts that wait on a person by rule, newest time and jobs, and acknowledges all of a group', async () => {
    alerts = [
      alert('a1', { jobId: 'job-one', raisedAt: '2026-12-02T11:00:00.000Z' }), alert('a2', { jobId: 'job-two', repo: 'acme/app', raisedAt: '2026-12-02T11:30:00.000Z' }),
      alert('c1', { rule: 'budget', kind: 'budget', severity: 'critical', jobId: undefined, subject: 'day', text: 'Day budget at 90%.' }),
      alert('done', { acknowledgedAt: '2026-12-02T11:40:00.000Z' }),
    ];
    await render(VIEW, 'UsageOpenAlerts', {}, true);
    expect(calls[0]).toMatchObject({ path: '/api/usage/alerts?state=open', method: 'GET' });
    const groups = [...document.querySelectorAll('[data-slot="usage-alert-group"]')];
    expect(groups.map((g) => g.getAttribute('data-rule'))).toEqual(['budget', 'runaway-calls']);
    expect(texts('usage-alert-group-text')).toEqual(['Day budget at 90%.', 'Alert a2.']);
    expect(texts('usage-alert-group-line')[1]).toMatch(/^2 open · newest \d{4}-\d{2}-\d{2} \d{2}:\d{2} · acme\/app, 2 jobs/);
    await click(button(/^Acknowledge$/, groups[1]!));
    expect(calls.filter((c) => c.method === 'POST')).toEqual([
      { path: '/ui/api/usage-alerts/a2', method: 'POST', body: { action: 'acknowledge' } },
      { path: '/ui/api/usage-alerts/a1', method: 'POST', body: { action: 'acknowledge' } },
    ]);
    await click(button(/^Snooze 1 hour$/, document.querySelector('[data-rule="budget"]')!));
    expect(calls.filter((c) => c.method === 'POST').at(-1)).toEqual({ path: '/ui/api/usage-alerts/c1', method: 'POST', body: { action: 'snooze', minutes: 60 } });
  });

  it('says so when no alert waits on a person', async () => {
    alerts = [alert('gone', { clearedAt: '2026-12-02T11:50:00.000Z' })];
    await render(VIEW, 'UsageOpenAlerts', {}, true);
    expect(texts('usage-alerts-none')).toEqual(['No open alerts.']);
    expect(document.querySelector('[data-slot="usage-alert-group"]')).toBeNull();
  });
});

describe('Settings, Usage alerts (issue #3023 part 4)', () => {
  it('lists the rules as a table, one row each with no rule\'s fields open, and saves the JSON only when it changed', async () => {
    await render('../../ui/src/views/usage-alert-rules.tsx', 'UsageAlertRules');
    const rows = [...document.querySelectorAll('[data-slot="usage-alert-rule"]')];
    expect(rows).toHaveLength(DEFAULT_USAGE_ALERTS.rules.length);
    expect([...rows[0]!.querySelectorAll('td')].map((c) => c.textContent)).toEqual(['budget', '', 'warning', 'every job', 'at 50, 80, 100% of each token budget', 'Edit']);
    expect(document.querySelectorAll('[data-slot="usage-alert-form-rule"]')).toHaveLength(0);
    expect(document.querySelector('[aria-label="Usage alert rules (JSON)"]')!.closest('details')).not.toBeNull();
    const save = button(/^Save$/)!;
    expect(save.disabled).toBe(true);
    const area = document.querySelector('textarea')!;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { set.call(area, '[]'); area.dispatchEvent(new Event('input', { bubbles: true })); });
    await click(button(/^Save$/));
    expect(calls.at(-1)).toMatchObject({ path: '/ui/api/usage-alerts/rules', method: 'POST', body: { rules: [] } });
  });
});

describe('Settings, Usage alerts table (issue #3501)', () => {
  it('finds rules by a search, and turns one off from its row', async () => {
    await render('../../ui/src/views/usage-alert-rules.tsx', 'UsageAlertRules');
    const search = document.querySelector('[aria-label="Search the rules"]') as HTMLInputElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'runaway'); search.dispatchEvent(new Event('input', { bubbles: true })); });
    const ids = [...document.querySelectorAll('[data-slot="usage-alert-rule"]')].map((r) => r.getAttribute('data-rule'));
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => DEFAULT_USAGE_ALERTS.rules.find((r) => r.id === id)!.kind === 'runaway')).toBe(true);
    await click(document.querySelector(`[aria-label="${ids[0]}: enabled"]`) as HTMLButtonElement);
    expect((JSON.parse(document.querySelector('textarea')!.value) as { id: string; on: boolean }[]).find((r) => r.id === ids[0])!.on).toBe(false);
  });
});

describe('Settings, Usage alerts preview (issue #3023 part 5)', () => {
  it('previews the edited rules, saved or not, and shows what each would have raised', async () => {
    await render('../../ui/src/views/usage-alert-rules.tsx', 'UsageAlertRules');
    await click(button(/^Preview$/));
    expect(calls.at(-1)).toMatchObject({ path: '/ui/api/usage-alerts/preview', method: 'POST', body: { rules: DEFAULT_USAGE_ALERTS.rules } });
    expect(texts('usage-alert-preview-rule')).toEqual(['budget: A budget rule is not previewed.', 'spike-tokens: would have raised 2 alerts in the last 30 days.']);
    expect(document.querySelector('[data-slot="usage-alert-preview"]')?.textContent).toContain('2026-12-01 09:00 UTC: A spike.');
    expect(calls.some((c) => c.path === '/ui/api/usage-alerts/rules' && c.method === 'POST')).toBe(false);
  });
});

describe('Settings, Usage alerts form (issue #3023 part 33)', () => {
  const field = (rule: number, label: string) => document.querySelectorAll('[data-slot="usage-alert-form-rule"]')[rule]!.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLSelectElement;
  const type = async (el: HTMLInputElement | HTMLSelectElement, v: string) => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v); el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); });
    await settle();
  };

  const edit = (id: string) => click(button(/^Edit$/, document.querySelector(`[data-slot="usage-alert-rule"][data-rule="${id}"]`)!));

  it('Edit opens one rule\'s fields; it edits a rule, removes one and adds one; the JSON shows it and Save sends it', async () => {
    await render('../../ui/src/views/usage-alert-rules.tsx', 'UsageAlertRules');
    const n = DEFAULT_USAGE_ALERTS.rules.length;
    await edit('budget');
    expect(document.querySelectorAll('[data-slot="usage-alert-form-rule"]')).toHaveLength(1);
    await type(field(0, 'budget: dailyCap'), '5');
    await edit('runaway-calls');
    expect(document.querySelectorAll('[data-slot="usage-alert-form-rule"]')).toHaveLength(1);
    await type(field(0, 'runaway-calls: action'), 'park');
    // A number being typed that does not parse yet changes nothing.
    await type(field(0, 'runaway-calls: limit'), '');
    expect(JSON.parse(document.querySelector('textarea')!.value)[1]).toMatchObject({ action: 'park', limit: 200 });
    await edit('runaway-repeats');
    await click(button(/^Remove$/, document.querySelector('[data-slot="usage-alert-form-rule"]')!));
    expect(document.querySelectorAll('[data-slot="usage-alert-form-rule"]')).toHaveLength(0);
    await type(document.querySelector('[aria-label="New rule kind"]') as HTMLSelectElement, 'drift');
    await click(button(/^Add rule$/));
    const rules = JSON.parse(document.querySelector('textarea')!.value) as { id: string; kind: string; dailyCap: number }[];
    expect(rules).toHaveLength(n);
    expect(rules[0]!.dailyCap).toBe(5);
    expect(rules.map((r) => r.id)).not.toContain('runaway-repeats');
    expect(rules.at(-1)).toMatchObject({ id: 'drift', kind: 'drift' });
    // A new rule opens for editing.
    expect(field(0, 'drift: check')).toBeDefined();
    await click(button(/^Save$/));
    expect(calls.at(-1)).toMatchObject({ path: '/ui/api/usage-alerts/rules', method: 'POST', body: { rules } });
  });

  it('says so when the JSON is not a list of rules', async () => {
    await render('../../ui/src/views/usage-alert-rules.tsx', 'UsageAlertRules');
    const area = document.querySelector('textarea')!;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { set.call(area, '[{'); area.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(document.querySelectorAll('[data-slot="usage-alert-form-rule"]')).toHaveLength(0);
    expect(document.querySelector('[data-slot="usage-alert-form"]')?.textContent).toContain('The form shows the rules once the JSON below is a list of rules.');
  });
});
