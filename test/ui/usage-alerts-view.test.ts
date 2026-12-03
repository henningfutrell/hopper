// @vitest-environment happy-dom
// Issue #3023 part 4: the Alerts panel (on the job view and on the Financials view) and Settings → Usage alerts, rendered
// against a fake of GET /api/usage/alerts, GET /api/usage-alerts/rules and their POSTs.
//
// Feature: usage alerts in the UI
//   Scenario: the job's Alerts panel lists its alerts, open first, and hides when it has none
//   Scenario: Acknowledge and Snooze send the act and show the answer
//   Scenario: the Financials view's Alerts panel says so when no alert was raised
//   Scenario: Settings lists the rules and saves the JSON
//   Scenario: Preview shows what the edited rules would have raised, and saves nothing (part 5)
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

async function render(module: string, name: string, props: Record<string, unknown> = {}) {
  calls = [];
  localStorage.clear();
  localStorage.setItem('jh_session', 'a'.repeat(64));
  vi.stubGlobal('fetch', fakeDaemon());
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  // Browser code, type-checked by ui/tsconfig.json: imported by path.
  const m = (await import(module)) as Record<string, (p: Record<string, unknown>) => ReturnType<typeof createElement>>;
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(m[name]!, props)); });
  await settle();
}

const settle = async () => { for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const texts = (slot: string) => [...document.querySelectorAll(`[data-slot="${slot}"]`)].map((e) => e.textContent ?? '');
const button = (text: RegExp, within: ParentNode = document) => [...within.querySelectorAll('button')].find((b) => text.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
const click = async (b: HTMLButtonElement | undefined) => { expect(b).toBeDefined(); await act(async () => { b!.click(); }); await settle(); };

afterEach(() => { act(() => root?.unmount()); root = undefined; vi.unstubAllGlobals(); });

const VIEW = '../../ui/src/views/usage-alerts.tsx';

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

  it('on the Financials view, reads the newest alerts and says so when none was raised', async () => {
    alerts = [];
    await render(VIEW, 'FinancialsAlerts');
    expect(calls[0]).toMatchObject({ path: '/api/usage/alerts?state=all&limit=50' });
    expect(document.querySelector('[data-slot="usage-alerts"]')?.textContent).toContain('No usage alert was raised.');
  });
});

describe('Settings, Usage alerts (issue #3023 part 4)', () => {
  it('lists the rules, one line each, and saves the JSON only when it changed', async () => {
    await render('../../ui/src/views/usage-alert-rules.tsx', 'UsageAlertRules');
    expect(texts('usage-alert-rule')).toHaveLength(DEFAULT_USAGE_ALERTS.rules.length);
    expect(texts('usage-alert-rule')[0]).toMatch(/^budget · on · warning/);
    const save = button(/^Save$/)!;
    expect(save.disabled).toBe(true);
    const area = document.querySelector('textarea')!;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { set.call(area, '[]'); area.dispatchEvent(new Event('input', { bubbles: true })); });
    await click(button(/^Save$/));
    expect(calls.at(-1)).toMatchObject({ path: '/ui/api/usage-alerts/rules', method: 'POST', body: { rules: [] } });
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
