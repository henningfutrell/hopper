// Issue #3021 part 3: prices, billing modes and usage projects in Settings, an admin's — the drafts, what a save sends, the
// one-click price for an unpriced model, and the reconciliation's words. Pure.
import { describe, expect, it } from 'vitest';
import { SHIPPED_PRICES, type UsagePricingView } from '../../src/domain/price-book.ts';
import type { UsageReconciliation } from '../../src/domain/usage-reconciliation.ts';
import { attributionDraftOf, attributionPatch, pricingDraftOf, pricingPatch, reconciliationLine, suggestedPrice, withSuggestedPrice } from '../../ui/src/model/usage-pricing.ts';

const PRICE = { model: 'gpt-9', provider: 'openai', validFrom: '2026-12-02', input: 1, output: 2, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2 };
const VIEW: UsagePricingView = {
  own: [], shipped: SHIPPED_PRICES,
  accounts: [{ account: 'ent@example.com', mode: 'usage-based', from: 'detected' }, { account: 'max@example.com', mode: 'subscription', seatFeeUsd: 200, from: 'setting' }],
  unpriced: [{ model: 'claude-opus-6', tokens: 2_000_000, jobs: 3 }, { model: 'gpt-9', tokens: 10, jobs: 1 }],
};
const TODAY = '2026-12-02';

describe('prices and billing modes in Settings (issue #3021 part 3)', () => {
  it('starts from the saved values: own prices as JSON, each account with its own setting or none', () => {
    const d = pricingDraftOf(VIEW);
    expect(JSON.parse(d.prices)).toEqual([]);
    expect(d.accounts).toEqual({ 'ent@example.com': { mode: '', seatFee: '' }, 'max@example.com': { mode: 'subscription', seatFee: '200' } });
    expect(pricingPatch(VIEW, d, TODAY, false)).toEqual({ ok: true, patch: undefined, reprices: [] });
  });

  it('sends the accounts with a setting only, and a seat fee as a number', () => {
    const d = pricingDraftOf(VIEW);
    const next = { ...d, accounts: { ...d.accounts, 'ent@example.com': { mode: 'api-key' as const, seatFee: '' }, 'max@example.com': { mode: '' as const, seatFee: '' } } };
    expect(pricingPatch(VIEW, next, TODAY, false)).toEqual({ ok: true, patch: { accounts: [{ account: 'ent@example.com', mode: 'api-key' }] }, reprices: [] });
    const fee = { ...d, accounts: { ...d.accounts, 'max@example.com': { mode: 'subscription' as const, seatFee: 'x' } } };
    expect(pricingPatch(VIEW, fee, TODAY, false)).toEqual({ ok: false, error: 'Seat fee of max@example.com: a number of US dollars from 0' });
  });

  it('needs the reprice box for a price from before today, and sends reprice with it', () => {
    const d = { ...pricingDraftOf(VIEW), prices: JSON.stringify([{ ...PRICE, validFrom: '2026-11-01' }]) };
    expect(pricingPatch(VIEW, d, TODAY, false)).toEqual({ ok: false, error: 'This change reprices spend already kept (gpt-9 from 2026-11-01). Tick the box to reprice it.', reprices: ['gpt-9 from 2026-11-01'] });
    expect(pricingPatch(VIEW, d, TODAY, true)).toEqual({ ok: true, patch: { prices: [{ ...PRICE, validFrom: '2026-11-01' }], reprice: true }, reprices: ['gpt-9 from 2026-11-01'] });
    const fromToday = { ...pricingDraftOf(VIEW), prices: JSON.stringify([PRICE]) };
    expect(pricingPatch(VIEW, fromToday, TODAY, false)).toEqual({ ok: true, patch: { prices: [PRICE] }, reprices: [] });
    expect(pricingPatch(VIEW, { ...d, prices: '{' }, TODAY, false)).toEqual({ ok: false, error: 'Prices: not JSON' });
    expect(pricingPatch(VIEW, { ...d, prices: '{}' }, TODAY, false)).toEqual({ ok: false, error: 'Prices: not a list' });
  });

  it('suggests a price for an unpriced Claude model from the newest shipped model of its family, from the first day kept', () => {
    const opus = SHIPPED_PRICES.find((p) => p.model === 'claude-opus-5-5')!;
    expect(suggestedPrice(VIEW, 'claude-opus-6')).toEqual({ ...opus, model: 'claude-opus-6', validFrom: '2000-01-01' });
    // No family: the row is there to fill in, every price 0.
    expect(suggestedPrice(VIEW, 'gpt-9')).toEqual({ model: 'gpt-9', provider: 'unknown', validFrom: '2000-01-01', input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 });
    const d = withSuggestedPrice(pricingDraftOf(VIEW), VIEW, 'claude-opus-6');
    expect(JSON.parse(d.prices)).toEqual([{ ...opus, model: 'claude-opus-6', validFrom: '2000-01-01' }]);
    // A second click adds nothing: the model already has a draft price.
    expect(withSuggestedPrice(d, VIEW, 'claude-opus-6')).toBe(d);
  });
});

describe('usage projects in Settings (issue #3021 part 3)', () => {
  const S = { projects: [{ name: 'Garden', repos: ['owner/shed'] }], labels: true };
  it('sends the projects or the labels switch when they change', () => {
    const d = attributionDraftOf(S);
    expect(attributionPatch(S, d)).toEqual({ ok: true, patch: undefined });
    expect(attributionPatch(S, { ...d, labels: false })).toEqual({ ok: true, patch: { labels: false } });
    expect(attributionPatch(S, { ...d, projects: '[]' })).toEqual({ ok: true, patch: { projects: [] } });
    expect(attributionPatch(S, { ...d, projects: 'nope' })).toEqual({ ok: false, error: 'Projects: not JSON' });
    expect(attributionPatch(S, { ...d, projects: '{}' })).toEqual({ ok: false, error: 'Projects: not a list' });
  });
});

describe('reconciliation in words (issue #3021 part 3)', () => {
  it('says the total difference, and when no account is usage-based', () => {
    const r: UsageReconciliation = { from: '2026-11-03', to: '2026-12-01', accounts: ['ent@example.com'], rows: [], total: { ledgerUsd: 4, reportUsd: 3.5, differenceUsd: 0.5 } };
    expect(reconciliationLine(r)).toBe('Ledger $4.00, daily report $3.50: the ledger is $0.50 above the report from 2026-11-03 to 2026-12-01.');
    expect(reconciliationLine({ ...r, total: { ledgerUsd: 3, reportUsd: 3.5, differenceUsd: -0.5 } })).toBe('Ledger $3.00, daily report $3.50: the ledger is $0.50 below the report from 2026-11-03 to 2026-12-01. Use outside the hopper counts in the report only.');
    expect(reconciliationLine({ ...r, total: { ledgerUsd: 3.5, reportUsd: 3.5, differenceUsd: 0 } })).toBe('Ledger $3.50, daily report $3.50: they agree from 2026-11-03 to 2026-12-01.');
    expect(reconciliationLine({ ...r, accounts: [] })).toBe('No usage-based account: nothing to reconcile. Reconciliation compares the ledger with the Analytics API\'s daily report of usage-based accounts.');
  });
});
