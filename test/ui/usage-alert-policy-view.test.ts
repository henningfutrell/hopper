// @vitest-environment happy-dom
// Issue #3023 part 26: Settings → Usage alert policy, rendered against a fake of GET /api/usage-alerts/policy and its POSTs.
//
// Feature: the org layer of the usage alert rules in Settings
//   Scenario: it lists the rules that apply to the user's jobs, each with its layer, and the overrides
//   Scenario: an admin saves the org rules and the allowed actions
//   Scenario: an admin grants an override and removes one
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_USAGE_ALERTS } from '../../src/domain/usage-alerts.ts';
import type { UsageAlertPolicy } from '../../src/domain/usage-alert-policy.ts';

const orgRule = { ...DEFAULT_USAGE_ALERTS.rules[0]!, id: 'org-budget' };
const policy: UsageAlertPolicy = {
  rules: [orgRule], actions: ['notify', 'park', 'hold'],
  overrides: [{ name: 'trial', rule: 'org-budget', user: 'u2', reason: 'a trial week', expires: '2099-01-01T00:00:00.000Z', by: 'ada', at: '2026-12-03T00:00:00.000Z' }],
};
let calls: { path: string; method: string; body?: Record<string, unknown> }[] = [];
let root: Root | undefined;

function fakeDaemon() {
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  return vi.fn(async (input: string, init?: RequestInit) => {
    const path = String(input), method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ path, method, ...(body ? { body } : {}) });
    if (path === '/api/usage-alerts/policy') return json({ org: policy, effective: [{ layer: 'org', rule: orgRule }, { layer: 'user', rule: DEFAULT_USAGE_ALERTS.rules[1] }] });
    if (path === '/ui/api/usage-alerts/policy') return json({ ...policy, ...body });
    if (path === '/ui/api/usage-alerts/policy/overrides') return json({ ...policy, overrides: [...policy.overrides, { ...body, by: 'ada', at: '2026-12-03T00:00:00.000Z' }] });
    if (path === '/ui/api/usage-alerts/policy/overrides/remove') return json({ ...policy, overrides: [] });
    return json({});
  });
}

const settle = async () => { for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const texts = (slot: string) => [...document.querySelectorAll(`[data-slot="${slot}"]`)].map((e) => e.textContent ?? '');
const button = (text: RegExp) => [...document.querySelectorAll('button')].find((b) => text.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
const click = async (b: HTMLButtonElement | undefined) => { expect(b).toBeDefined(); await act(async () => { b!.click(); }); await settle(); };
const type = async (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
};
const lastPost = () => calls.filter((c) => c.method === 'POST').at(-1);
const field = (label: string) => document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;

const VIEW: string = '../../ui/src/views/usage-alert-policy.tsx';

async function render() {
  calls = [];
  localStorage.clear();
  localStorage.setItem('jh_session', 'a'.repeat(64));
  vi.stubGlobal('fetch', fakeDaemon());
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  // Browser code, type-checked by ui/tsconfig.json: imported by path.
  const m = (await import(VIEW)) as Record<string, () => ReturnType<typeof createElement>>;
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(m.UsageAlertPolicyView!)); });
  await settle();
}

afterEach(() => { act(() => root?.unmount()); root = undefined; vi.unstubAllGlobals(); });

describe('Settings, Usage alert policy (issue #3023 part 26)', () => {
  it('lists the rules that apply, each with its layer, and the overrides', async () => {
    await render();
    expect(calls[0]).toMatchObject({ path: '/api/usage-alerts/policy', method: 'GET' });
    const lines = texts('usage-alert-effective');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Org · org-budget · on/);
    expect(lines[1]).toMatch(/^Yours · /);
    expect(texts('usage-alert-override')[0]).toContain('trial · org-budget off for user u2');
  });

  it('saves the org rules and the allowed actions', async () => {
    await render();
    expect(button(/^Save org rules$/)!.disabled).toBe(true);
    await type(field('Org usage alert rules (JSON)'), '[]');
    await act(async () => { field('Allow hold').click(); });
    await click(button(/^Save org rules$/));
    expect(lastPost()).toMatchObject({ path: '/ui/api/usage-alerts/policy', method: 'POST', body: { rules: [], actions: ['notify', 'park'] } });
  });

  it('grants an override and removes one', async () => {
    await render();
    await type(field('Override name'), 'week');
    await type(field('Org rule'), 'org-budget');
    await type(field('User id'), 'u3');
    await type(field('Reason'), 'on leave');
    await type(field('Expires'), '2099-06-01T00:00');
    await click(button(/^Grant$/));
    expect(lastPost()).toMatchObject({ path: '/ui/api/usage-alerts/policy/overrides', method: 'POST', body: { name: 'week', rule: 'org-budget', user: 'u3', reason: 'on leave' } });
    await click(button(/^Remove$/));
    expect(lastPost()).toMatchObject({ path: '/ui/api/usage-alerts/policy/overrides/remove', method: 'POST', body: { name: 'trial' } });
  });
});
