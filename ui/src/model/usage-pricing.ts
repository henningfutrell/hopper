// Prices, billing modes and usage projects in Settings (issue #3021 part 3), an admin's: each as a draft a person edits —
// the own prices and the projects as JSON, each account's billing mode and seat fee —, what a save sends, the one-click price
// for a model the ledger holds with no price, and the reconciliation of the ledger with the daily report in one sentence.
// The daemon checks the rest and says why it refuses. Pure.
import type { AccountBilling, BillingMode, ModelPrice, UsageAttributionSettings, UsagePricingView, UsageReconciliation } from './wire.ts';

type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

/** One account's draft: its own billing mode (`''`: none, the mode is detected or the default) and seat fee. */
export interface AccountDraft { mode: BillingMode | ''; seatFee: string }
export interface PricingDraft { prices: string; accounts: Record<string, AccountDraft> }

export const pricingDraftOf = (v: UsagePricingView): PricingDraft => ({
  prices: JSON.stringify(v.own, null, 2),
  accounts: Object.fromEntries(v.accounts.map((a) => [a.account, a.from === 'setting' ? { mode: a.mode, seatFee: a.seatFeeUsd === undefined ? '' : String(a.seatFeeUsd) } : { mode: '' as const, seatFee: '' }])),
});

function listOf<T>(text: string, what: string): Checked<T[]> {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return { ok: false, error: `${what}: not JSON` }; }
  return Array.isArray(v) ? { ok: true, value: v as T[] } : { ok: false, error: `${what}: not a list` };
}

const priceKey = (p: Pick<ModelPrice, 'model' | 'validFrom'>): string => `${p.model} ${p.validFrom}`;

/** The prices a change adds, changes or removes whose valid-from day is before `today`: each reprices spend already kept. */
function reprices(from: readonly ModelPrice[], to: readonly ModelPrice[], today: string): string[] {
  const was = new Map(from.map((p) => [priceKey(p), JSON.stringify(p)])), now = new Map(to.map((p) => [priceKey(p), JSON.stringify(p)]));
  return [...new Set([...was.keys(), ...now.keys()])].filter((k) => k.split(' ')[1]! < today && was.get(k) !== now.get(k)).sort().map((k) => k.replace(' ', ' from '));
}

export type PricingPatch = { prices?: ModelPrice[]; accounts?: AccountBilling[]; reprice?: true };

/**
 * What a save sends: the fields that differ, each whole (undefined: nothing to save), and the prices that reprice kept spend;
 * or why the draft is refused. A change that reprices kept spend needs `reprice` (the person ticked the box).
 */
export function pricingPatch(v: UsagePricingView, d: PricingDraft, today: string, reprice: boolean):
  { ok: true; patch: PricingPatch | undefined; reprices: string[] } | { ok: false; error: string; reprices?: string[] } {
  const prices = listOf<ModelPrice>(d.prices, 'Prices');
  if (!prices.ok) return prices;
  const accounts: AccountBilling[] = [];
  for (const [account, a] of Object.entries(d.accounts)) {
    if (a.mode === '') continue;
    const fee = a.seatFee.trim() === '' ? undefined : Number(a.seatFee);
    if (fee !== undefined && (!Number.isFinite(fee) || fee < 0)) return { ok: false, error: `Seat fee of ${account}: a number of US dollars from 0` };
    accounts.push({ account, mode: a.mode, ...(fee !== undefined ? { seatFeeUsd: fee } : {}) });
  }
  const saved = v.accounts.filter((a) => a.from === 'setting').map(({ from: _, ...a }) => a);
  const patch: PricingPatch = {};
  if (JSON.stringify(prices.value) !== JSON.stringify(v.own)) patch.prices = prices.value;
  if (JSON.stringify(accounts) !== JSON.stringify(saved)) patch.accounts = accounts;
  const changed = reprices(v.own, prices.value, today);
  if (changed.length > 0 && !reprice) return { ok: false, error: `This change reprices spend already kept (${changed.join(', ')}). Tick the box to reprice it.`, reprices: changed };
  if (changed.length > 0) patch.reprice = true;
  return { ok: true, patch: Object.keys(patch).length > 0 ? patch : undefined, reprices: changed };
}

const FAMILY = /^claude-(opus|sonnet|haiku|fable|mythos)-/;

/**
 * The one-click price of an unpriced model, from the first day kept, so the spend already kept gets a cost: a Claude model's
 * is the newest shipped model of its family's; any other model's is a row to fill in, every price 0.
 */
export function suggestedPrice(v: UsagePricingView, model: string): ModelPrice {
  const validFrom = v.shipped[0]?.validFrom ?? '2000-01-01';
  const family = FAMILY.exec(model)?.[0];
  const like = family ? v.shipped.filter((p) => p.model.startsWith(family)).sort((a, b) => b.model.localeCompare(a.model, undefined, { numeric: true }))[0] : undefined;
  return like ? { ...like, model, validFrom } : { model, provider: 'unknown', validFrom, input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
}

/** The draft with the suggested price of `model` added to its prices; the same draft when they do not parse or already price it. */
export function withSuggestedPrice(d: PricingDraft, v: UsagePricingView, model: string): PricingDraft {
  const prices = listOf<ModelPrice>(d.prices, 'Prices');
  if (!prices.ok || prices.value.some((p) => p.model === model)) return d;
  return { ...d, prices: JSON.stringify([...prices.value, suggestedPrice(v, model)], null, 2) };
}

export interface AttributionDraft { projects: string; labels: boolean }

export const attributionDraftOf = (s: UsageAttributionSettings): AttributionDraft => ({ projects: JSON.stringify(s.projects, null, 2), labels: s.labels });

/** What a save of the usage projects sends: the fields that differ, each whole (undefined: nothing), or why it is refused. */
export function attributionPatch(s: UsageAttributionSettings, d: AttributionDraft): { ok: true; patch: Partial<UsageAttributionSettings> | undefined } | { ok: false; error: string } {
  const projects = listOf<UsageAttributionSettings['projects'][number]>(d.projects, 'Projects');
  if (!projects.ok) return projects;
  const patch: Partial<UsageAttributionSettings> = {};
  if (JSON.stringify(projects.value) !== JSON.stringify(s.projects)) patch.projects = projects.value;
  if (d.labels !== s.labels) patch.labels = d.labels;
  return { ok: true, patch: Object.keys(patch).length > 0 ? patch : undefined };
}

const dollars = (n: number): string => `$${Math.abs(n).toFixed(2)}`;

/** The reconciliation's total in one sentence. */
export function reconciliationLine(r: UsageReconciliation): string {
  if (r.accounts.length === 0) return 'No usage-based account: nothing to reconcile. Reconciliation compares the ledger with the Analytics API\'s daily report of usage-based accounts.';
  const { ledgerUsd, reportUsd, differenceUsd } = r.total, range = `from ${r.from} to ${r.to}`;
  const head = `Ledger $${ledgerUsd.toFixed(2)}, daily report $${reportUsd.toFixed(2)}`;
  if (differenceUsd === 0) return `${head}: they agree ${range}.`;
  return differenceUsd > 0 ? `${head}: the ledger is ${dollars(differenceUsd)} above the report ${range}.`
    : `${head}: the ledger is ${dollars(differenceUsd)} below the report ${range}. Use outside the hopper counts in the report only.`;
}
