// The user's pricing (issue #3021, design.md "The price book"): their price book over the shipped prices, and each
// account's billing mode. `pricingOfStore` also detects a usage-based account: one the Analytics API kept daily usage of
// (issue #2966, only an Enterprise organization's accounts have it); `bookOfStore` reads the settings only, for the paths
// that read cost at each checkpoint and need no billed cost (the token budget). `tierPricingOf` (issue #3023 part 19): the
// input prices the rogue prompt rule's tier check reads.
import { pricingOf, SHIPPED_PRICES, usagePricingOf, type Pricing } from '../domain/price-book.ts';
import type { TierPricing } from '../domain/usage-alert-prompt.ts';
import type { UserStore } from '../domain/ports.ts';

/** The user's price book, every account read as its own setting says (no detection). */
export const bookOfStore = (store: Pick<UserStore, 'settings'>): Pricing => pricingOf(usagePricingOf(store.settings.getUsagePricing()));

/** The price per million input tokens of each model of the user's price book, and its models: the shipped ones and their own. */
export function tierPricingOf(store: Pick<UserStore, 'settings'>): TierPricing {
  const own = usagePricingOf(store.settings.getUsagePricing()), book = pricingOf(own);
  return { priceOf: (model, at) => book.priceOf(model, at)?.input, models: [...new Set([...SHIPPED_PRICES, ...own.prices].map((p) => p.model))] };
}

/** The user's pricing, with the accounts the daily usage kept detected as usage-based. */
export function pricingOfStore(store: Pick<UserStore, 'settings' | 'dailyUsage'>): Pricing {
  const detected = new Set(store.dailyUsage.since('2000-01-01').map((d) => d.account));
  return pricingOf(usagePricingOf(store.settings.getUsagePricing()), detected);
}
