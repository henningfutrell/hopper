// The gateway role's slots (issue #3231 part 4, design.md "The gateway role"): 0..n gateway plugin instances, following the
// plugins config live (issue #356), each named after its instance. None unless the plugins config names one. One that cannot
// run — unknown plugin, invalid options, unavailable, create throwing — is shown with its reason; never a boot failure. A
// pass fails closed: while a gateway that would judge the text cannot run, throws, answers out of bounds or does not answer
// in `INSPECT_TIMEOUT_MS`, the pass throws, and its caller holds the text and tries again later.
import { applyGatewayVerdict, gatewayVerdictProblem, judges, type Gateway, type GatewayRequest, type GatewayVerdict } from '../domain/plugin-gateways.ts';
import type { InstanceSpec } from '../domain/types.ts';
import type { SlotDeps } from './router-slot.ts';
import { buildOne, followSpecs, type Built } from './source-slots.ts';

/** How long one gateway may take to judge one text. */
export const INSPECT_TIMEOUT_MS = 30_000;

/** The gateways as the plugins config names them now; one no longer named is dropped. */
export function applyGatewaySpecs(slot: { built?: Built<Gateway>[] }, specs: InstanceSpec[], deps: SlotDeps): Promise<boolean> {
  return followSpecs(slot, specs, {
    label: 'gateway', logger: deps.logger,
    build: async (spec) => {
      const b = await buildOne('gateway', spec, deps);
      return b.instance ? { ...b, instance: Object.create(b.instance, { name: { value: b.spec.name, enumerable: true } }) as Gateway } : b;
    },
  });
}

/** A pass through the gateways: the text they left, and the instances that took out a line. */
export interface GatewayPass { text: string; gateways: string[] }

async function timed(g: Gateway, request: GatewayRequest, timeoutMs: number): Promise<GatewayVerdict> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`gateway ${g.name} did not answer in ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    timer.unref();
  });
  try {
    return await Promise.race([g.inspect(request).catch((e: unknown) => { throw new Error(`gateway ${g.name}: ${(e as Error).message}`); }), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `request.text` through each gateway, in config order, each on the text the one before left; the lines of `keep` (indexes)
 * are never taken out. Undefined when no gateway is configured. Throws when one that could judge the boundary cannot run, or
 * one that does throws, hangs or answers out of bounds.
 */
export async function inspectThrough(built: Built<Gateway>[], request: GatewayRequest, keep: ReadonlySet<number>, timeoutMs = INSPECT_TIMEOUT_MS): Promise<GatewayPass | undefined> {
  if (built.length === 0) return undefined;
  let text = request.text;
  const gateways: string[] = [];
  for (const b of built) {
    // One that cannot run may have judged any boundary: fail closed.
    if (!b.instance) throw new Error(`gateway ${b.spec.name} cannot run: ${b.reason}`);
    if (!judges(b.instance, request.boundary)) continue;
    const verdict = await timed(b.instance, { ...request, text }, timeoutMs);
    const problem = gatewayVerdictProblem(verdict);
    if (problem) throw new Error(`gateway ${b.spec.name} answered ${problem}`);
    const out = applyGatewayVerdict(text, verdict, b.spec.name, keep);
    if (out.removed) { text = out.text; gateways.push(b.spec.name); }
  }
  return { text, gateways };
}
