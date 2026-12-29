// Tenant migration 138 (issue #3499, AGENTS.md "No prices"): the hopper keeps no model price and works out no cost. The
// migration drops the usage events' `cost_usd` and the token ledger's `priced_parts`, removes the price book setting,
// clears each open alert of a rule that read a cost, and keeps every token count and every other alert and setting.
import { describe, expect, it } from 'vitest';
import type { Db } from '../../src/store/db.ts';
import { noPrices } from '../../src/store/migration-no-prices.ts';
import { migrateTenant, TENANT_SCHEMA_VERSION } from '../../src/store/tenant-migrations.ts';
import { RECENT_TENANT_MIGRATIONS } from '../../src/store/tenant-migrations-recent.ts';
import { useTempStore } from './helpers.ts';

const t = useTempStore();
const VERSION = TENANT_SCHEMA_VERSION - RECENT_TENANT_MIGRATIONS.length + RECENT_TENANT_MIGRATIONS.indexOf(noPrices) + 1;
const AT = '2026-12-27T10:00:00.000Z';

const columns = (db: Db, table: string): string[] =>
  db.all('SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? ORDER BY column_name', table).map((r) => String(r.column_name));

function alert(db: Db, id: string, rule: string, facts: Record<string, unknown>): void {
  db.run('INSERT INTO usage_alerts (id, rule, key, base, raised_at, body) VALUES (?, ?, ?, ?, ?, ?)', id, rule, `${rule}:${id}`, 'all', AT,
    JSON.stringify({ id, rule, key: `${rule}:${id}`, base: 'all', raisedAt: AT, text: 'x', ...facts }));
}
const alertOf = (db: Db, id: string) => {
  const r = db.get('SELECT cleared_at, body FROM usage_alerts WHERE id = ?', id)!;
  return { clearedAt: r.cleared_at as string | null, body: JSON.parse(String(r.body)) as Record<string, unknown> };
};

describe('no prices: tenant migration 139 (issue #3499)', () => {
  it('drops the cost columns and the price book setting, and keeps the token counts', () => {
    const db = t.tenantAt(t.url(), VERSION - 1);
    expect(columns(db, 'usage_events')).toContain('cost_usd');
    expect(columns(db, 'job_token_use')).toContain('priced_parts');
    db.run("INSERT INTO settings (key, value) VALUES ('usagePricing', ?)", JSON.stringify({ prices: [{ model: 'm', validFrom: '2026-01-01' }], accounts: [] }));
    db.run("INSERT INTO settings (key, value) VALUES ('usageAttribution', ?)", JSON.stringify({ projects: [], labels: true }));

    migrateTenant(db, VERSION);

    expect(columns(db, 'usage_events')).not.toContain('cost_usd');
    expect(columns(db, 'usage_events')).toEqual(expect.arrayContaining(['input', 'output', 'cache_read', 'cache_write', 'reasoning']));
    expect(columns(db, 'job_token_use')).not.toContain('priced_parts');
    expect(columns(db, 'job_token_use')).toEqual(expect.arrayContaining(['input', 'output', 'cache_read', 'cache_write']));
    expect(db.get("SELECT value FROM settings WHERE key = 'usagePricing'")).toBeUndefined();
    expect(db.get("SELECT value FROM settings WHERE key = 'usageAttribution'")).toBeDefined();
    db.close();
  });

  it('takes each cost field and cost rule out of the settings records, and keeps their other fields', () => {
    const db = t.tenantAt(t.url(), VERSION - 1);
    const put = (key: string, v: unknown) => db.run('INSERT INTO settings (key, value) VALUES (?, ?)', key, JSON.stringify(v));
    const get = (key: string) => JSON.parse(String(db.get('SELECT value FROM settings WHERE key = ?', key)!.value)) as Record<string, unknown>;
    put('tokenBudget', { jobTokens: 1000, jobCostUsd: 5, dayTokens: 0, dayCostUsd: 20, repoMonthCostUsd: 3 });
    put('modelRouting', { on: true, cheap: { model: 'sonnet', jobTokens: 0, jobCostUsd: 5 }, strong: { model: '', jobTokens: 9, jobCostUsd: 0 }, repos: { 'o/r': { cheap: { jobCostUsd: 2, jobTokens: 7 } } } });
    const rule = { name: 'r', layer: 'user', on: true, match: {}, guard: { jobTokens: 5, jobCostUsd: 1, monthCostUsd: 9 } };
    put('routingPolicy', { version: 2, rules: [rule], overrides: [], history: [{ version: 2, at: AT, by: 'a', rules: [rule], overrides: [] }] });
    put('gradeSettings', { weights: { outcome: 3, cost: 1 }, costScaleUsd: 5, timeScaleMinutes: 60 });
    put('usageAlerts', { rules: [{ id: 'spike-cost', kind: 'spike', metric: 'costUsd' }, { id: 'mine', kind: 'drift', check: 'unpriced' }, { id: 'spike-tokens', kind: 'spike', metric: 'tokens' }] });
    put('financials', { decimals: 2, seats: { idle: 0.2 }, currency: { code: 'EUR', rate: 1 }, columns: ['tokens', 'costUsd', 'billedUsd'], trailingDays: 7 });
    put('usageSinks', { sinks: [{ name: 's', read: 'stats', query: 'groupBy=model&metrics=tokens,cost' }, { name: 'f', read: 'financials', query: 'by=billing_mode&range=month' }] });

    migrateTenant(db, VERSION);

    expect(get('tokenBudget')).toEqual({ jobTokens: 1000, dayTokens: 0 });
    expect(get('modelRouting')).toEqual({ on: true, cheap: { model: 'sonnet', jobTokens: 0 }, strong: { model: '', jobTokens: 9 }, repos: { 'o/r': { cheap: { jobTokens: 7 } } } });
    const guard = { jobTokens: 5 };
    expect(get('routingPolicy')).toMatchObject({ version: 2, rules: [{ name: 'r', guard }], history: [{ rules: [{ guard }] }] });
    expect(get('gradeSettings')).toEqual({ weights: { outcome: 3 }, timeScaleMinutes: 60 });
    expect(get('usageAlerts')).toEqual({ rules: [{ id: 'spike-tokens', kind: 'spike', metric: 'tokens' }] });
    expect(get('financials')).toEqual({ columns: ['tokens'], trailingDays: 7 });
    expect(get('usageSinks')).toEqual({ sinks: [{ name: 's', read: 'stats', query: 'groupBy=model&metrics=tokens' }, { name: 'f', read: 'financials', query: 'by=repo&range=month' }] });
    db.close();
  });

  it('clears each open alert of a rule that read a cost, and leaves the others', () => {
    const db = t.tenantAt(t.url(), VERSION - 1);
    alert(db, 'a1', 'drift-unpriced', { kind: 'drift', check: 'unpriced', unit: 'tokens' });
    alert(db, 'a2', 'spike-cost', { kind: 'spike', metric: 'costUsd', unit: 'USD' });
    alert(db, 'a3', 'reconcile-cost', { kind: 'reconcile', unit: 'USD' });
    alert(db, 'a4', 'prompt-tier', { kind: 'prompt', check: 'tier', unit: 'ratio' });
    alert(db, 'a5', 'spike-tokens', { kind: 'spike', metric: 'tokens', unit: 'tokens' });
    alert(db, 'a6', 'drift-served', { kind: 'drift', check: 'served', unit: 'tokens' });

    migrateTenant(db, VERSION);

    for (const id of ['a1', 'a2', 'a3', 'a4']) {
      const a = alertOf(db, id);
      expect(a.clearedAt).not.toBeNull();
      expect(a.body).toMatchObject({ clearedAt: a.clearedAt, cleared: 'off' });
    }
    for (const id of ['a5', 'a6']) expect(alertOf(db, id)).toMatchObject({ clearedAt: null, body: expect.not.objectContaining({ cleared: expect.anything() }) });
    db.close();
  });
});
