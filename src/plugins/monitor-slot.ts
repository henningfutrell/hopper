// The monitor role's slots (issue #3231 part 2, design.md "One plugin model"): 0..n monitor plugin instances, following the
// plugins config live (issue #356), each named after its instance. None unless the plugins config names one. One that cannot
// run — unknown plugin, invalid options, unavailable, create throwing — is dropped with its reason, and a wait on it is a
// broken check, tried again later; never a boot failure. A read that hangs ends at `WATCH_TIMEOUT_MS`, so one monitor never
// holds the wait checks of every other job.
import type { Monitor } from '../domain/plugin-monitors.ts';
import { MAX_TARGET } from '../domain/plugin-monitors.ts';
import type { InstanceSpec } from '../domain/types.ts';
import type { SlotDeps } from './router-slot.ts';
import { buildOne, followSpecs, type Built } from './source-slots.ts';

/** How long one read of a target may take. */
export const WATCH_TIMEOUT_MS = 30_000;

/** The monitors as the plugins config names them now; one no longer named is stopped. */
export function applyMonitorSpecs(slot: { built?: Built<Monitor>[] }, specs: InstanceSpec[], deps: SlotDeps): Promise<boolean> {
  return followSpecs(slot, specs, {
    label: 'monitor', logger: deps.logger,
    build: async (spec) => {
      const b = await buildOne('monitor', spec, deps);
      return b.instance ? { ...b, instance: Object.create(b.instance, { name: { value: b.spec.name, enumerable: true } }) as Monitor } : b;
    },
  });
}

/**
 * What monitor `name` reads of `target` now: its answer, unchecked (plugin-monitors.ts checks it); undefined when no monitor of
 * that name is configured. Throws when it cannot run, refuses the target, throws, or takes longer than `timeoutMs`.
 */
export async function watchThrough(built: Built<Monitor>[], name: string, target: string, timeoutMs = WATCH_TIMEOUT_MS): Promise<unknown> {
  const b = built.find((x) => x.spec.name === name);
  if (!b) return undefined;
  if (!b.instance) throw new Error(`monitor ${name} cannot run: ${b.reason}`);
  if (target.length > MAX_TARGET) throw new Error(`a target is at most ${MAX_TARGET} characters`);
  const refused = b.instance.check?.(target);
  if (refused) throw new Error(`monitor ${name} reads no such target: ${refused}`);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`monitor ${name} did not answer in ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    timer.unref();
  });
  try {
    return await Promise.race([b.instance.watch(target), late]);
  } finally {
    clearTimeout(timer);
  }
}
