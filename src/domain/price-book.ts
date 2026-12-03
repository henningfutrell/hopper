// The price book and billing modes (issue #3021, design.md "The price book"): what a model's tokens cost on the API, per
// million tokens, from a valid-from day, and how each account is billed. The hopper ships list prices for Claude models; a
// user's own prices are added to them, and on the same model and day the user's win. A ledger row is priced at the price
// valid on the day of its last counted message, so a new price changes later spend and leaves earlier spend as it was. A
// price whose valid-from day is in the past reprices spend already kept: the change must say so (`reprice`), and its event
// names each such price. Every cost is a **list-price equivalent**; it is the **billed cost** only on an account whose
// billing mode is `usage-based` or `api-key`. A `subscription` account is billed its seat fee, not its tokens. Pure.
import { z } from 'zod';

export const BILLING_MODES = ['subscription', 'usage-based', 'api-key'] as const;
export type BillingMode = (typeof BILLING_MODES)[number];

/** One model's price in US dollars per million tokens, from `validFrom` (a UTC day, `YYYY-MM-DD`) on. */
export interface ModelPrice {
  model: string; provider: string; validFrom: string;
  input: number; output: number; cacheRead: number;
  /** A cache write to the five-minute cache, and to the one-hour cache. */
  cacheWrite5m: number; cacheWrite1h: number;
  /** Reasoning output, a part of the output (part 5); absent: the output price. */
  reasoning?: number;
  /**
   * Multipliers of a call's cost (part 5): `fast`, a call at fast speed; `flex` and `batch`, a call of that service tier;
   * `region`, every call at this price (a regional endpoint). Absent: 1.
   */
  fast?: number; flex?: number; batch?: number; region?: number;
}

/** The multipliers a call's speed or service tier picks, by name. */
export const PRICE_MULTIPLIERS = ['fast', 'flex', 'batch'] as const;

/** How one account is billed. `seatFeeUsd`: the seat's fee per month, a configured number. */
export interface AccountBilling { account: string; mode: BillingMode; seatFeeUsd?: number }

/** A user's price book and billing modes: each own price, added to the shipped ones, and each account's billing. */
export interface UsagePricingSettings { prices: ModelPrice[]; accounts: AccountBilling[] }

export const DEFAULT_USAGE_PRICING: UsagePricingSettings = { prices: [], accounts: [] };

/** One model the ledger holds with no price: its tokens and how many jobs spent them. */
export interface UnpricedModel { model: string; tokens: number; jobs: number }

/** One account the ledger or the settings name, with its billing mode and where the mode comes from. */
export interface AccountBillingView extends AccountBilling { from: 'setting' | 'detected' | 'default' }

/** `GET /api/usage/pricing`: the user's own prices as saved, the shipped prices, each account's billing, the unpriced models. */
export interface UsagePricingView { own: ModelPrice[]; shipped: readonly ModelPrice[]; accounts: AccountBillingView[]; unpriced: UnpricedModel[] }

/** The valid-from day of every shipped price: they hold for all spend kept. */
export const SHIPPED_FROM = '2000-01-01';

/**
 * List prices in US dollars per million tokens: input, output, cache read. A cache write is 1.25 × input (5 minutes), 2 ×
 * (an hour). A batch is 0.5 × on every model; fast mode 2 × on the models in FAST, the only ones that offer it.
 */
const LIST: Record<string, readonly [number, number, number]> = {
  'claude-fable-5-2': [8, 40, 0.2], 'claude-mythos-5-2': [8, 40, 0.2], 'claude-haiku-5-5': [0.1, 0.5, 0.01], 'claude-fable-5-1': [10, 50, 0.25], 'claude-mythos-5-1': [10, 50, 0.25], 'claude-fable-5': [10, 50, 1], 'claude-mythos-5': [10, 50, 1],
  'claude-opus-5-5': [4, 20, 0.2], 'claude-opus-5': [5, 25, 0.5], 'claude-opus-4-8': [5, 25, 0.5], 'claude-opus-4-7': [5, 25, 0.5],
  'claude-opus-4-6': [5, 25, 0.5], 'claude-opus-4-5': [5, 25, 0.5], 'claude-opus-4-1': [15, 75, 1.5], 'claude-opus-4': [15, 75, 1.5],
  'claude-sonnet-5-5': [2, 10, 0.2], 'claude-sonnet-5': [2, 10, 0.2], 'claude-sonnet-4-6': [3, 15, 0.3], 'claude-sonnet-4-5': [3, 15, 0.3],
  'claude-sonnet-4': [3, 15, 0.3], 'claude-haiku-4-5': [1, 5, 0.1], 'claude-3-5-haiku': [0.8, 4, 0.08],
};

const FAST = new Set(['claude-fable-5-2', 'claude-mythos-5-2', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8']);

/** The prices the hopper ships: the list prices of Claude models. */
export const SHIPPED_PRICES: readonly ModelPrice[] = Object.entries(LIST).map(([model, [input, output, cacheRead]]) => ({
  model, provider: 'anthropic', validFrom: SHIPPED_FROM, input, output, cacheRead, cacheWrite5m: input * 1.25, cacheWrite1h: input * 2,
  ...(FAST.has(model) ? { fast: 2 } : {}), batch: 0.5,
}));

/** A model id as the price book names it: no provider prefix, no date, no context marker. */
export const priceKey = (model: string): string => model.replace(/^(anthropic\.|us\.anthropic\.)/, '').replace(/\[[^\]]*\]$/, '').replace(/[-@]\d{8}$/, '').replace(/-v\d+(:\d+)?$/, '');

/** The prices and billing modes a cost is read with. */
export interface Pricing {
  /** The price of `model` valid on the day of `at` (an ISO time; absent: the newest), or undefined: no price. */
  priceOf(model: string, at?: string): ModelPrice | undefined;
  /** How `account` is billed: its own setting, else `usage-based` when detected, else `subscription`. */
  modeOf(account?: string): BillingMode;
}

/** The pricing of a user's settings: their prices over the shipped ones; `detected`: the accounts known to be usage-based. */
export function pricingOf(s: UsagePricingSettings = DEFAULT_USAGE_PRICING, detected: ReadonlySet<string> = new Set()): Pricing {
  const byModel = new Map<string, ModelPrice[]>();
  // Shipped first, the user's after: a sort that keeps order puts the user's last on the same day, so they win.
  for (const p of [...SHIPPED_PRICES, ...s.prices]) {
    const key = priceKey(p.model);
    byModel.set(key, [...(byModel.get(key) ?? []), p]);
  }
  for (const list of byModel.values()) list.sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  const modes = new Map(s.accounts.map((a) => [a.account, a.mode]));
  return {
    priceOf(model, at) {
      const list = byModel.get(priceKey(model));
      if (!list) return undefined;
      const day = at?.slice(0, 10);
      return day === undefined ? list.at(-1) : list.filter((p) => p.validFrom <= day).at(-1);
    },
    modeOf: (account) => (account === undefined ? undefined : modes.get(account) ?? (detected.has(account) ? 'usage-based' : undefined)) ?? 'subscription',
  };
}

/** The pricing of the shipped prices alone, every account on a subscription. */
export const SHIPPED_PRICING: Pricing = pricingOf();

/** Whether a mode's list-price equivalent is what is billed. */
export const isBilled = (mode: BillingMode): boolean => mode !== 'subscription';

const usd = z.number().min(0).max(100_000);
const times = z.number().positive().max(100);
const day = z.iso.date();
const name = z.string().trim().min(1).max(200);

export const MODEL_PRICE = z.strictObject({
  model: name, provider: name.max(60), validFrom: day,
  input: usd, output: usd, cacheRead: usd, cacheWrite5m: usd, cacheWrite1h: usd,
  reasoning: usd.optional(), fast: times.optional(), flex: times.optional(), batch: times.optional(), region: times.optional(),
});

export const ACCOUNT_BILLING = z.strictObject({ account: name, mode: z.enum(BILLING_MODES), seatFeeUsd: usd.optional() });

export const USAGE_PRICING = z.strictObject({
  prices: z.array(MODEL_PRICE).max(500).superRefine((prices, ctx) => {
    const seen = new Set<string>();
    for (const p of prices) {
      const key = `${priceKey(p.model)} ${p.validFrom}`;
      if (seen.has(key)) ctx.addIssue({ code: 'custom', message: `${p.model} has two prices from ${p.validFrom}` });
      seen.add(key);
    }
  }),
  accounts: z.array(ACCOUNT_BILLING).max(200).superRefine((accounts, ctx) => {
    const seen = new Set<string>();
    for (const a of accounts) {
      if (seen.has(a.account)) ctx.addIssue({ code: 'custom', message: `account ${a.account} is named twice` });
      seen.add(a.account);
    }
  }),
});

export const usagePricingOf = (s: Partial<UsagePricingSettings> | undefined): UsagePricingSettings => ({ ...DEFAULT_USAGE_PRICING, ...s });

const same = (a: ModelPrice, b: ModelPrice): boolean => JSON.stringify(MODEL_PRICE.parse(a)) === JSON.stringify(MODEL_PRICE.parse(b));

/**
 * The prices a change adds, changes or removes whose valid-from day is before `today` (`YYYY-MM-DD`): each reprices spend
 * already kept. A price is its model and its day.
 */
export function repricedBy(from: readonly ModelPrice[], to: readonly ModelPrice[], today: string): { model: string; validFrom: string }[] {
  const keyOf = (p: ModelPrice): string => `${priceKey(p.model)} ${p.validFrom}`;
  const was = new Map(from.map((p) => [keyOf(p), p])), now = new Map(to.map((p) => [keyOf(p), p]));
  const out = new Map<string, { model: string; validFrom: string }>();
  for (const [key, p] of [...was, ...now]) {
    if (p.validFrom >= today) continue;
    const a = was.get(key), b = now.get(key);
    if (!a || !b || !same(a, b)) out.set(key, { model: priceKey(p.model), validFrom: p.validFrom });
  }
  return [...out.values()].sort((a, b) => a.model.localeCompare(b.model) || a.validFrom.localeCompare(b.validFrom));
}
