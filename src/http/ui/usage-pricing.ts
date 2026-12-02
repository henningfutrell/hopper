// The price book and billing modes (issue #3021, design.md "The price book"): GET /api/usage/pricing reads the user's
// prices over the shipped ones, each account's billing mode, and the models the ledger holds that have no price;
// POST /ui/api/usage/pricing, an admin's, saves the user's own prices and the accounts' billing, each whole. A price
// whose valid-from day is before today reprices spend already kept: the change says `reprice`, and its event names it.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { repricedBy, SHIPPED_PRICES, USAGE_PRICING, usagePricingOf, type AccountBilling, type BillingMode, type ModelPrice, type UsagePricingSettings } from '../../domain/price-book.ts';
import type { Clock } from '../../domain/ports.ts';
import { pricingOfStore } from '../../engine/usage-pricing.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

/** Either field, each whole; one left out keeps its value. `reprice`: the change may reprice spend already kept. */
export const usagePricingBody = USAGE_PRICING.partial().extend({ reprice: z.literal(true).optional() })
  .refine((b) => b.prices !== undefined || b.accounts !== undefined, { message: 'name prices or accounts' });

/** One model the ledger holds with no price: its tokens and how many jobs spent them. */
export interface UnpricedModel { model: string; tokens: number; jobs: number }

/** One account the ledger or the settings name, with its billing mode and where the mode comes from. */
export interface AccountBillingView extends AccountBilling { from: 'setting' | 'detected' | 'default' }

/** `GET /api/usage/pricing`. */
export interface UsagePricingView {
  /** The user's own prices, as saved. */
  own: ModelPrice[];
  /** The shipped prices. */
  shipped: readonly ModelPrice[];
  accounts: AccountBillingView[];
  unpriced: UnpricedModel[];
}

export const USAGE_PRICING_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage/pricing', tag: 'Machines and usage', summary: 'The price book and billing modes', description: 'Issue #3021: what the token ledger prices tokens with. `shipped`: the list prices the hopper ships for Claude models; `own`: the user\'s own prices, added to them — on the same model and day the user\'s win. Each price: `model`, `provider`, `validFrom` (a UTC day: it holds from then on), and US dollars per million tokens of `input`, `output`, `cacheRead`, `cacheWrite5m` and `cacheWrite1h`. A ledger row is priced at the price valid on the day of its session\'s last counted message. `accounts`: each account the ledger or the settings name, its billing `mode` (`subscription`: billed its seat fee, not its tokens; `usage-based` and `api-key`: billed its tokens) and its `seatFeeUsd`, and `from`: `setting`, `detected` (usage-based: the Analytics API keeps daily usage of it) or `default` (subscription). `unpriced`: the models in the ledger that have no price, with their tokens and jobs: their cost is not known, never 0.', returns: '`UsagePricingView`' },
  { method: 'post', path: '/ui/api/usage/pricing', tag: 'Machines and usage', summary: 'Change the price book or billing modes', description: 'Either field, each whole; one left out keeps its value (`usage_pricing.settings_changed`). `prices`: the user\'s own prices (two of one model and day are refused); `accounts`: each account\'s billing `mode` and `seatFeeUsd` (one named twice is refused). A price added, changed or removed whose `validFrom` is before today (UTC) reprices spend already kept: the change needs `reprice: true` (else 400), and its event names each such price (`repriced`). A price from today or later changes no kept spend. Applies to the next read, without a restart.', role: 'admin', body: usagePricingBody, returns: '`UsagePricingView`', errors: [400] },
];

/** Since when the unpriced list reads the ledger. */
const UNPRICED_DAYS = 90;
const DAY_MS = 86_400_000;

export function usagePricingView(t: Pick<TenantParts, 'store'>, now: Date): UsagePricingView {
  const s = usagePricingOf(t.store.settings.getUsagePricing());
  const pricing = pricingOfStore(t.store);
  const since = new Date(now.getTime() - UNPRICED_DAYS * DAY_MS).toISOString();
  const entries = t.store.tokenLedger.list({ since });
  const unpriced = new Map<string, { tokens: number; jobs: Set<string> }>();
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.account !== undefined) seen.add(e.account);
    if (pricing.priceOf(e.model, e.last ?? e.readAt)) continue;
    const u = unpriced.get(e.model) ?? { tokens: 0, jobs: new Set<string>() };
    u.tokens += e.input + e.output + e.cacheRead + e.cacheWrite;
    u.jobs.add(e.jobId);
    unpriced.set(e.model, u);
  }
  const own = new Map(s.accounts.map((a) => [a.account, a]));
  const accounts = [...new Set([...own.keys(), ...seen])].sort().map((account): AccountBillingView => {
    const set = own.get(account);
    if (set) return { ...set, from: 'setting' };
    const mode: BillingMode = pricing.modeOf(account);
    return { account, mode, from: mode === 'subscription' ? 'default' : 'detected' };
  });
  return {
    own: s.prices, shipped: SHIPPED_PRICES, accounts,
    unpriced: [...unpriced].map(([model, u]) => ({ model, tokens: u.tokens, jobs: u.jobs.size })).sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model)),
  };
}

export function registerUsagePricingRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts; clock: Clock }): void {
  app.get('/api/usage/pricing', async (req) => usagePricingView(o.tenant(req), o.clock.now()));
  app.post('/ui/api/usage/pricing', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the price book');
    const t = o.tenant(req);
    const { reprice, ...patch } = parseWith(usagePricingBody, req.body);
    const today = o.clock.now().toISOString().slice(0, 10);
    t.store.tx(() => {
      const from = usagePricingOf(t.store.settings.getUsagePricing());
      const to: UsagePricingSettings = { prices: patch.prices ?? from.prices, accounts: patch.accounts ?? from.accounts };
      if (JSON.stringify(from) === JSON.stringify(to)) return;
      const repriced = repricedBy(from.prices, to.prices, today);
      if (repriced.length > 0 && !reprice) {
        throw new HttpError(400, `this change reprices spend already kept (${repriced.map((r) => `${r.model} from ${r.validFrom}`).join(', ')}): send reprice: true to do it, or give a price a validFrom of ${today} or later`);
      }
      t.store.settings.setUsagePricing(to);
      t.store.events.append({ type: 'usage_pricing.settings_changed', data: { from, to, ...(repriced.length > 0 ? { repriced } : {}), by: personOf(s) } });
    });
    return usagePricingView(t, o.clock.now());
  });
}

