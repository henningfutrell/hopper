// Tenant migration 139 (issue #3499, AGENTS.md "No prices"): the hopper keeps no model price and works out no cost. It drops
// what held a price or a cost it worked out: the usage events' `cost_usd`, the token ledger's `priced_parts`, and the price
// book setting (`usagePricing`: own prices, billing modes and seat fees). It clears each open alert of a rule that read a
// cost (a `USD` alert, the `reconcile` kind, the drift rule's `unpriced` check, the rogue prompt rule's `tier` check), as an
// alert whose rule is gone clears (`off`). Each settings record that held a cost loses it (`STRIPS`): a user's here, the
// instance's (the org's alert rules, the routing policy) in instance migration 54 (`noPriceSettings`); its token and other
// fields stay. Token counts, and the usage and limits a provider reported, are not touched.
import type { Db } from './db.ts';

/** A record's JSON, and what stays of it; undefined: nothing changes. */
type Strip = (value: Record<string, unknown>) => Record<string, unknown> | undefined;

type Rule = { id?: unknown; kind?: unknown; check?: unknown; metric?: unknown };
/** A usage alert rule that read a cost: the reconciliation kind, a cost metric, the unpriced and tier checks. */
const costRule = (r: Rule): boolean => r.kind === 'reconcile' || r.metric === 'costUsd' || (r.kind === 'drift' && r.check === 'unpriced') || (r.kind === 'prompt' && r.check === 'tier');
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);
const without = (v: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> | undefined =>
  keys.some((k) => k in v) ? Object.fromEntries(Object.entries(v).filter(([k]) => !keys.includes(k))) : undefined;

/** Alert rules with no cost rule, and the overrides of the rules that stay. */
function alertRules(v: Record<string, unknown>): Record<string, unknown> | undefined {
  const rules = list(v.rules), kept = rules.filter((r) => !costRule(r as Rule));
  if (kept.length === rules.length) return undefined;
  const gone = new Set(rules.filter((r) => costRule(r as Rule)).map((r) => r.id));
  return { ...v, rules: kept, ...('overrides' in v ? { overrides: list(v.overrides).filter((o) => !gone.has(o.rule)) } : {}) };
}

/** A sink's query with no `cost` metric, and a financials sink's with no `provider` or `billing_mode` group (`repo` in its place). */
function sinkQuery(read: unknown, query: string): string {
  const p = new URLSearchParams(query);
  const metrics = p.get('metrics');
  if (metrics !== null) { const m = metrics.split(',').filter((x) => x.trim() !== 'cost').join(','); if (m) p.set('metrics', m); else p.delete('metrics'); }
  if (read === 'financials' && (p.get('by') === 'provider' || p.get('by') === 'billing_mode')) p.set('by', 'repo');
  const out = p.toString();
  return out === new URLSearchParams(query).toString() ? query : out;
}

const COST_CAPS = ['jobCostUsd', 'dayCostUsd', 'repoDayCostUsd', 'monthCostUsd', 'repoMonthCostUsd', 'projectMonthCostUsd'];
/** An object with no cost cap (an object that holds one, else itself). */
const capsOff = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v) ? without(v as Record<string, unknown>, COST_CAPS) ?? v : v);
const changed = (a: unknown, b: unknown): boolean => JSON.stringify(a) !== JSON.stringify(b);

/** Routing policy rules whose guardrails, and overrides whose widened guardrails, hold no cost cap. */
const policyRules = (v: unknown): unknown => list(v).map((r) => ('guard' in r ? { ...r, guard: capsOff(r.guard) } : r));
const policyOverrides = (v: unknown): unknown => list(v).map((o) => ('widen' in o ? { ...o, widen: capsOff(o.widen) } : o));
function routingPolicy(v: Record<string, unknown>): Record<string, unknown> | undefined {
  const next: Record<string, unknown> = { ...v };
  if ('rules' in v) next.rules = policyRules(v.rules);
  if ('overrides' in v) next.overrides = policyOverrides(v.overrides);
  if ('history' in v) next.history = list(v.history).map((h) => ({ ...h, ...('rules' in h ? { rules: policyRules(h.rules) } : {}), ...('overrides' in h ? { overrides: policyOverrides(h.overrides) } : {}) }));
  return changed(next, v) ? next : undefined;
}

/** Model routing whose choices and repositories' budgets hold no cost cap. */
function modelRouting(v: Record<string, unknown>): Record<string, unknown> | undefined {
  const next: Record<string, unknown> = { ...v, ...('cheap' in v ? { cheap: capsOff(v.cheap) } : {}), ...('strong' in v ? { strong: capsOff(v.strong) } : {}) };
  if (v.repos && typeof v.repos === 'object' && !Array.isArray(v.repos)) {
    next.repos = Object.fromEntries(Object.entries(v.repos as Record<string, unknown>).map(([repo, b]) => [repo,
      b && typeof b === 'object' && !Array.isArray(b) ? Object.fromEntries(Object.entries(b as Record<string, unknown>).map(([choice, c]) => [choice, capsOff(c)])) : b]));
  }
  return changed(next, v) ? next : undefined;
}

/** The settings records that held a cost, by key, and what each loses. Each reader already passes over these fields. */
const STRIPS: Record<string, Strip> = {
  tokenBudget: (v) => without(v, COST_CAPS),
  modelRouting,
  routingPolicy,
  gradeSettings: (v) => {
    const next = without(v, ['costScaleUsd']) ?? { ...v };
    if (next.weights && typeof next.weights === 'object' && 'cost' in next.weights) next.weights = without(next.weights as Record<string, unknown>, ['cost']);
    return changed(next, v) ? next : undefined;
  },
  usageAlerts: alertRules,
  usageAlertPolicy: alertRules,
  financials: (v) => {
    const cut = without(v, ['decimals', 'seats', 'currency']) ?? { ...v };
    const columns = Array.isArray(v.columns) ? v.columns.filter((c) => c !== 'costUsd' && c !== 'billedUsd') : undefined;
    if (columns && columns.length !== (v.columns as unknown[]).length) { if (columns.length) cut.columns = columns; else delete cut.columns; }
    return JSON.stringify(cut) === JSON.stringify(v) ? undefined : cut;
  },
  usageSinks: (v) => {
    const sinks = list(v.sinks), next = sinks.map((s) => (typeof s.query === 'string' ? { ...s, query: sinkQuery(s.read, s.query) } : s));
    return JSON.stringify(next) === JSON.stringify(sinks) ? undefined : { ...v, sinks: next };
  },
};

/** Each settings record of the schema the store is on loses its cost fields: a user's (tenant migration 139), the instance's (migration 54). */
export function noPriceSettings(db: Db): void {
  for (const [key, strip] of Object.entries(STRIPS)) {
    const row = db.get('SELECT value FROM settings WHERE key = ?', key);
    if (!row) continue;
    const value = JSON.parse(String(row.value)) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const kept = strip(value as Record<string, unknown>);
    if (kept) db.run('UPDATE settings SET value = ? WHERE key = ?', JSON.stringify(kept), key);
  }
}

export function noPrices(db: Db): void {
  db.exec(`ALTER TABLE usage_events DROP COLUMN IF EXISTS cost_usd;
    ALTER TABLE job_token_use DROP COLUMN IF EXISTS priced_parts;
    DELETE FROM settings WHERE key = 'usagePricing';`);
  const at = new Date().toISOString();
  for (const row of db.all('SELECT id, body FROM usage_alerts WHERE cleared_at IS NULL')) {
    const a = JSON.parse(String(row.body)) as Record<string, unknown>;
    const budget = typeof a.budget === 'string' ? a.budget : '', subject = typeof a.subject === 'string' ? a.subject : '';
    const cost = a.unit === 'USD' || costRule(a as Rule) || a.check === 'unpriced' || a.check === 'tier' || budget.endsWith('CostUsd') || subject.startsWith('account:');
    if (!cost) continue;
    db.run('UPDATE usage_alerts SET cleared_at = ?, body = ? WHERE id = ?', at, JSON.stringify({ ...a, clearedAt: at, cleared: 'off' }), String(row.id));
  }
  noPriceSettings(db);
}
