// The Signal format role's slots (issue #3294 part 6, design.md "The Signal format role"): 0..n `signal-format` plugin
// instances, following the plugins config live (issue #356), each named after its instance; the nine bundled formats unless
// the plugins config names others. One that cannot run, or whose header or secretFrom is not one the hopper can use, is shown
// with its reason; never a boot failure. A signed webhook gets its format through `formatThrough`, guarded: a signature check
// fails closed (a throw, a promise or anything but `true` does not hold), and a read that throws, answers a promise or
// answers out of bounds is an error (400), never a kept Signal.
import { boundedRead, signalFormatProblem, type SignalFormatPlugin } from '../domain/plugin-signal-formats.ts';
import { SIGNAL_FORMATS } from '../domain/signal-formats.ts';
import type { InstanceSpec } from '../domain/types.ts';
import type { SlotDeps } from './router-slot.ts';
import { buildOne, followSpecs, type Built } from './source-slots.ts';

/** The Signal formats a plugins config with no `signalFormats` section has: each bundled format, named after it. */
export const DEFAULT_SIGNAL_FORMATS: readonly InstanceSpec[] = SIGNAL_FORMATS.map((f) => ({ name: f, plugin: f }));

/** The Signal formats as the plugins config names them now; one no longer named is dropped. */
export function applySignalFormatSpecs(slot: { built?: Built<SignalFormatPlugin>[] }, specs: InstanceSpec[], deps: SlotDeps): Promise<boolean> {
  return followSpecs(slot, specs, {
    label: 'Signal format', logger: deps.logger,
    build: async (spec) => {
      const b = await buildOne('signal-format', spec, deps, { check: signalFormatProblem });
      return b.instance ? { ...b, instance: Object.create(b.instance, { name: { value: b.spec.name, enumerable: true } }) as SignalFormatPlugin } : b;
    },
  });
}

/** The format the plugins config names `name`, guarded; or why there is none that runs. */
export function formatThrough(built: readonly Built<SignalFormatPlugin>[], name: string): SignalFormatPlugin | { problem: string } {
  const b = built.find((x) => x.spec.name === name);
  if (!b) return { problem: `the Signal format ${name} is no Signal format of the plugins config` };
  if (!b.instance) return { problem: `the Signal format ${name} cannot run: ${b.reason}` };
  const f = b.instance;
  return {
    name, header: f.header, secretFrom: f.secretFrom,
    signed(secret, body, signature, at) {
      try {
        const r: unknown = f.signed(secret, body, signature, at);
        if (r instanceof Promise) r.catch(() => undefined);
        return r === true;
      } catch {
        return false;
      }
    },
    read(json, headers, secret) {
      let r: unknown;
      try { r = f.read(json, headers, secret); } catch (e) { return { error: `the Signal format ${name} could not read the delivery: ${(e as Error).message}` }; }
      if (r instanceof Promise) { r.catch(() => undefined); return { error: `the Signal format ${name} answered a promise: a Signal format answers at once` }; }
      const bounded = boundedRead(r);
      return 'problem' in bounded ? { error: `the Signal format ${name} answered ${bounded.problem}` } : bounded;
    },
    ...(f.acknowledge ? {
      acknowledge(kept: { replayed: boolean }) {
        try {
          const r: unknown = f.acknowledge!(kept);
          return r !== null && typeof r === 'object' && !Array.isArray(r) && !(r instanceof Promise) ? r as Record<string, unknown> : undefined;
        } catch {
          return undefined;
        }
      },
    } : {}),
  } as SignalFormatPlugin;
}
