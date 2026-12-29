// The v1 payload schemas of the events whose cost fields issue #3499 removed ("No prices"): each is the current v2 schema with
// those fields put back where v1 had them, so stored v1 events still read and their docs/schemas files stay as written.
// Built from the current schemas (`noPricesV1`), not copied, so a later additive change cannot make the two drift apart
// in anything but the cost fields.
import { z } from 'zod';

type Z = z.ZodType;
type Shape = Record<string, Z>;

/** `s` with `fn` applied at `path`: object keys, `[]` an array's element, `*` a record's values, `|<kind>` a union's variant. */
function at(s: Z, path: readonly string[], fn: (s: Z) => Z): Z {
  // An optional part stays optional: `fn` and the rest of the path see what it holds.
  if (s instanceof z.ZodOptional) return at(s.unwrap() as Z, path, fn).optional();
  if (path.length === 0) return fn(s);
  const [step, ...rest] = path as [string, ...string[]];
  if (s instanceof z.ZodArray && step === '[]') return s.clone({ ...s.def, element: at(s.element as Z, rest, fn) } as typeof s.def);
  if (s instanceof z.ZodRecord && step === '*') return s.clone({ ...s.def, valueType: at(s.valueType as Z, rest, fn) } as typeof s.def);
  if (s instanceof z.ZodDiscriminatedUnion && step.startsWith('|')) {
    const kind = step.slice(1);
    const options = (s.options as Z[]).map((o) => ((o as z.ZodObject).shape.kind as z.ZodLiteral).value === kind ? at(o, rest, fn) : o);
    return z.discriminatedUnion('kind', options as [z.ZodObject, ...z.ZodObject[]]);
  }
  if (s instanceof z.ZodObject) return z.strictObject({ ...(s.shape as Shape), [step]: at((s.shape as Shape)[step]!, rest, fn) });
  throw new Error(`legacy-no-prices: no ${step} in the schema`);
}

/** An object with `add` put in after `after` (first when `after` is undefined), its other keys in their order. */
const insert = (s: Z, after: string | undefined, add: Shape): Z => {
  const entries = Object.entries((s as z.ZodObject).shape as Shape);
  const i = after === undefined ? 0 : entries.findIndex(([k]) => k === after) + 1;
  return z.strictObject(Object.fromEntries([...entries.slice(0, i), ...Object.entries(add), ...entries.slice(i)]));
};
/** An enum with `values` put back at `index`. */
const enumWith = (s: Z, index: number, ...values: string[]): Z => {
  const now = (s as z.ZodEnum).options as string[];
  return z.enum([...now.slice(0, index), ...values, ...now.slice(index)] as [string, ...string[]]);
};
const keep = (s: Z, path: readonly string[], fn: (s: Z) => Z): Z => at(s, path, fn);

const usd = z.number().min(0).max(1e6);
const n = z.number(), n0 = z.number().min(0);

/** The guardrails' cost caps of v1, after their token caps. */
const guardV1 = (g: Z): Z => insert(insert(insert(g, 'jobTokens', { jobCostUsd: usd.optional() }), 'dayTokens', { dayCostUsd: usd.optional() }), 'monthTokens', { monthCostUsd: usd.optional() });
/** The stage knobs of v1: `priceRatio` after `confidence`. */
const knobsV1 = (k: Z): Z => insert(k, 'confidence', { priceRatio: z.number().min(0).max(1).optional() });
const policyLayersV1 = (l: Z): Z => [
  (s: Z) => keep(s, ['rules', '[]', 'guard'], guardV1), (s: Z) => keep(s, ['rules', '[]', 'prefer', 'stage'], knobsV1), (s: Z) => keep(s, ['overrides', '[]', 'widen'], guardV1),
].reduce((s, f) => f(s), l);

/** A policy decision of v1: a job cap in dollars, a spend cap's unit, a stage's price ratio. */
const decisionV1 = (d: Z): Z => [
  (s: Z) => keep(s, ['budget'], (b) => insert(b, 'jobTokens', { jobCostUsd: n })),
  (s: Z) => keep(s, ['spend', '[]'], (c) => insert(c, 'period', { unit: z.enum(['tokens', 'USD']) })),
  (s: Z) => keep(s, ['strategy', 'stage'], (st) => insert(st, 'confidence', { priceRatio: n })),
  (s: Z) => keep(s, ['shadow', 'stage'], (st) => insert(st, 'confidence', { priceRatio: n })),
].reduce((s, f) => f(s), d);

/** A usage alert rule of v1: the cost metric, the unpriced and tier checks, the reconciliation kind. */
const ruleV1 = (r: Z): Z => {
  const common = (r as z.ZodDiscriminatedUnion).options[0] as z.ZodObject;
  const { kind: _k, thresholds: _t, ...base } = common.shape as Shape;
  const reconcile = z.strictObject({ kind: z.literal('reconcile'), ...base, share: z.number().min(1).max(1000), minimum: z.number().min(0), days: z.number().int().min(1).max(30), direction: z.enum(['above', 'either']) });
  const u = [
    (s: Z) => keep(s, ['|runaway', 'metric'], (m) => enumWith(m, 1, 'costUsd')), (s: Z) => keep(s, ['|spike', 'metric'], (m) => enumWith(m, 1, 'costUsd')),
    (s: Z) => keep(s, ['|drift', 'check'], (c) => enumWith(c, 1, 'unpriced')), (s: Z) => keep(s, ['|prompt', 'check'], (c) => enumWith(c, 5, 'tier')),
  ].reduce((s, f) => f(s), r) as z.ZodDiscriminatedUnion;
  const options = u.options as z.ZodObject[], content = options.findIndex((o) => (o.shape.kind as z.ZodLiteral).value === 'content');
  return z.discriminatedUnion('kind', [...options.slice(0, content), reconcile, ...options.slice(content)] as [z.ZodObject, ...z.ZodObject[]]);
};

/** A raised alert of v1: the cost budgets, the `USD` unit, the reconciliation kind, the unpriced and tier checks, the routed model. */
const raisedV1 = (a: Z): Z => {
  const BUDGETS = ['jobTokens', 'jobCostUsd', 'dayTokens', 'dayCostUsd', 'repoDayTokens', 'repoDayCostUsd', 'monthTokens', 'monthCostUsd', 'repoMonthTokens', 'repoMonthCostUsd', 'projectMonthTokens', 'projectMonthCostUsd', 'accountDayCostUsd'] as const;
  return [
    (s: Z) => keep(s, ['budget'], () => z.enum(BUDGETS)),
    (s: Z) => keep(s, ['kind'], (k) => enumWith(k, 5, 'reconcile')),
    (s: Z) => keep(s, ['metric'], (m) => enumWith(m, 1, 'costUsd')),
    (s: Z) => keep(s, ['check'], (c) => enumWith(enumWith(c, 1, 'unpriced'), 8, 'tier')),
    (s: Z) => keep(s, ['unit'], (u) => enumWith(u, 1, 'USD')),
    (s: Z) => insert(s, 'harness', { routedModel: z.string().optional() }),
  ].reduce((s, f) => f(s), a);
};

const fromTo = (s: Z, fn: (x: Z) => Z): Z => keep(keep(s, ['from'], fn), ['to'], fn);

/** `<type>.v1` of each event issue #3499 took a cost field out of, from the current (v2) schemas. */
export function noPricesV1(current: Readonly<Record<string, Z>>): Record<string, Z> {
  const of = (t: string): Z => current[t]!;
  return {
    'financials.settings_changed.v1': fromTo(of('financials.settings_changed'), (s) => [
      (x: Z) => keep(x, ['columns', '[]'], (c) => enumWith(c, 2, 'costUsd', 'billedUsd')),
      (x: Z) => insert(x, 'columns', { decimals: z.number().int(), seats: z.strictObject({ idleValue: n, heavyValue: n }).optional() }),
      (x: Z) => insert(x, 'reasoningShift', { currency: z.strictObject({ code: z.string(), perUsd: n }).optional() }),
    ].reduce((y, f) => f(y), s)),
    'job.budget_set.v1': fromTo(of('job.budget_set'), (b) => insert(b, 'jobTokens', { jobCostUsd: n })),
    'job.queued.v1': [
      (s: Z) => keep(s, ['spec', 'modelRoute', 'budget'], (b) => insert(b, 'jobTokens', { jobCostUsd: n })),
      (s: Z) => keep(s, ['spec', 'routingPolicy'], decisionV1),
    ].reduce((s, f) => f(s), of('job.queued')),
    'job.turn_routed.v1': keep(of('job.turn_routed'), ['signal'], (e) => enumWith(e, 8, 'price')),
    'model_routing.settings_changed.v1': fromTo(of('model_routing.settings_changed'), (m) => [
      (x: Z) => keep(x, ['cheap'], (c) => insert(c, 'jobTokens', { jobCostUsd: usd })), (x: Z) => keep(x, ['strong'], (c) => insert(c, 'jobTokens', { jobCostUsd: usd })),
      (x: Z) => keep(x, ['repos', '*', 'cheap'], (c) => insert(c, 'jobTokens', { jobCostUsd: usd.optional() })), (x: Z) => keep(x, ['repos', '*', 'strong'], (c) => insert(c, 'jobTokens', { jobCostUsd: usd.optional() })),
    ].reduce((y, f) => f(y), m)),
    'routing_policy.changed.v1': fromTo(of('routing_policy.changed'), policyLayersV1),
    'token_budget.settings_changed.v1': fromTo(of('token_budget.settings_changed'), () => z.strictObject({
      jobTokens: n0, jobCostUsd: n0, dayTokens: n0.optional(), dayCostUsd: n0.optional(), repoDayTokens: n0.optional(), repoDayCostUsd: n0.optional(), monthTokens: n0.optional(), monthCostUsd: n0.optional(),
      repoMonthTokens: n0.optional(), repoMonthCostUsd: n0.optional(), projectMonthTokens: n0.optional(), projectMonthCostUsd: n0.optional(),
    })),
    'usage_alert.raised.v1': raisedV1(of('usage_alert.raised')),
    'usage_alert.quiet_ended.v1': raisedV1(of('usage_alert.quiet_ended')),
    'usage_alert.rules_changed.v1': fromTo(of('usage_alert.rules_changed'), (s) => keep(s, ['rules', '[]'], ruleV1)),
    'usage_alert.policy_changed.v1': fromTo(of('usage_alert.policy_changed'), (s) => keep(s, ['rules', '[]'], ruleV1)),
  };
}
