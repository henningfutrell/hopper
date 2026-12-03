// Reconciliation (issue #3021 part 3, design.md "Reconciliation"): for each usage-based account, the token ledger's cost of
// each UTC day beside what the Analytics API's daily report (issue #2966) says the account cost that day, and the
// difference, so drift in the price book or in the session-log parser shows. The report counts all of the account's use,
// also work outside the hopper, so a ledger below the report is not by itself an error; a ledger above it is. Pure.
import type { Pricing } from './price-book.ts';
import { sumTokenUse, type TokenLedgerEntry } from './token-usage.ts';
import type { DailyUsage } from './usage.ts';

/** One account and UTC day: the ledger's side and the report's. No report that day: `reportUsd`, `differenceUsd` absent. */
export interface ReconciliationRow {
  account: string; date: string;
  /** The ledger's list-price cost of the day's rows: on a usage-based account, the billed cost. */
  ledgerUsd: number; ledgerTokens: number;
  reportUsd: number | undefined; reportTokens: number | undefined;
  /** `ledgerUsd - reportUsd`, to the cent. */
  differenceUsd: number | undefined;
  /** False: a model in the day's rows has no price, and its `unpricedTokens` count no cost. */
  costKnown: boolean; unpricedTokens: number;
}

/** `GET /api/usage/reconciliation`. `total`: the days that have a report only, so both sides cover the same days. */
export interface UsageReconciliation {
  from: string; to: string;
  /** The usage-based accounts reconciled. */
  accounts: string[];
  rows: ReconciliationRow[];
  total: { ledgerUsd: number; reportUsd: number; differenceUsd: number };
}

const cents = (usd: number): number => Math.round(usd * 100) / 100;

/** The reconciliation of `entries` with `daily` over the UTC days `from` to `to`, each inclusive. */
export function reconcileUsage(entries: readonly TokenLedgerEntry[], daily: readonly DailyUsage[], pricing: Pricing, range: { from: string; to: string }): UsageReconciliation {
  const within = (date: string): boolean => date >= range.from && date <= range.to;
  const based = (account: string | undefined): account is string => account !== undefined && pricing.modeOf(account) === 'usage-based';
  const ledger = new Map<string, TokenLedgerEntry[]>();
  for (const e of entries) {
    const date = (e.last ?? e.readAt).slice(0, 10);
    if (!based(e.account) || !within(date)) continue;
    const key = `${e.account} ${date}`;
    ledger.set(key, [...(ledger.get(key) ?? []), e]);
  }
  const reports = new Map(daily.filter((d) => based(d.account) && within(d.date)).map((d) => [`${d.account} ${d.date}`, d]));
  const accounts = new Set<string>([...entries.map((e) => e.account), ...daily.map((d) => d.account)].filter(based));
  const total = { ledgerUsd: 0, reportUsd: 0, differenceUsd: 0 };
  const rows = [...new Set([...ledger.keys(), ...reports.keys()])].sort().map((key): ReconciliationRow => {
    const [account = '', date = ''] = key.split(' ');
    const t = sumTokenUse(ledger.get(key) ?? [], pricing), d = reports.get(key);
    const ledgerUsd = cents(t.cost.equivalentUsd), reportUsd = d && d.costCents / 100;
    if (reportUsd !== undefined) { total.ledgerUsd += ledgerUsd; total.reportUsd += reportUsd; }
    return {
      account, date, ledgerUsd, reportUsd, differenceUsd: reportUsd === undefined ? undefined : cents(ledgerUsd - reportUsd),
      ledgerTokens: t.input + t.output + t.cacheRead + t.cacheWrite,
      reportTokens: d && d.tokens.input + d.tokens.output + d.tokens.cacheRead + d.tokens.cacheCreation,
      costKnown: t.cost.costKnown, unpricedTokens: t.cost.unpricedTokens,
    };
  });
  return {
    from: range.from, to: range.to, accounts: [...accounts].sort(), rows,
    total: { ledgerUsd: cents(total.ledgerUsd), reportUsd: cents(total.reportUsd), differenceUsd: cents(total.ledgerUsd - total.reportUsd) },
  };
}
