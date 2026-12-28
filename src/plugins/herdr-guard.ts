// The herdr guard of a plugins config edit (issue #3477, design.md "omp needs herdr"): an edit after which omp would run on
// a machine that did not run it before is refused when herdr is not installed there. A machine that has omp already is not
// asked again, so its other options can still be edited; its omp jobs fail at their start (src/executors/herdr-required.ts).
import type { HerdrInstall } from '../domain/herdr-install.ts';
import type { ConfiguredInstance, InstanceSpec, PluginsEdit } from '../domain/types.ts';
import { herdrRequiredError, requiresHerdr } from '../executors/herdr-required.ts';
import type { EditRefusal } from './edit.ts';
import local from './machine-source/local/index.ts';

/** An executor that would newly run on a machine, and needs herdr there. */
export interface HerdrNeed { executor: string; machine: string }

/** The first of these executors whose jobs need herdr installed on their machine; undefined: none. */
export const herdrExecutor = (names: readonly string[], executors: readonly InstanceSpec[]): string | undefined =>
  names.find((n) => requiresHerdr(executors.find((x) => x.name === n)?.plugin));

export const herdrRequired = (n: HerdrNeed, install?: HerdrInstall): EditRefusal => ({ ok: false, code: 'herdr-required', error: herdrRequiredError(n.executor, n.machine, 'save again', install) });

/** The executors a machine runs: those it names; this machine naming none runs every one. */
function runs(machine: InstanceSpec, options: Record<string, unknown> | undefined, all: readonly string[]): readonly string[] {
  const named = options?.executors;
  if (Array.isArray(named)) return named as string[];
  return machine.plugin === local.id ? all : [];
}

/** What the edit would newly run where herdr must be. */
export function newHerdrNeeds(e: PluginsEdit, configured: readonly ConfiguredInstance[]): HerdrNeed[] {
  const of = (role: ConfiguredInstance['role']): InstanceSpec[] => configured.filter((c) => c.role === role).map((c) => c.instance);
  const executors = of('executor'), all = executors.map((x) => x.name);
  if (e.action === 'add' && e.role === 'executor' && requiresHerdr(e.plugin)) {
    return of('machine-source').filter((m) => runs(m, m.options, [e.name]).includes(e.name)).map((m) => ({ executor: e.name, machine: m.name }));
  }
  if (e.action !== 'options' || e.role !== 'machine-source') return [];
  const m = of('machine-source').find((x) => x.name === e.name);
  if (!m) return [];
  const before = runs(m, m.options, all);
  const executor = herdrExecutor(runs(m, e.options, all).filter((x) => !before.includes(x)), executors);
  return executor === undefined ? [] : [{ executor, machine: m.name }];
}

/** Why the edit is refused; undefined: herdr is on each machine it newly needs. `missing` asks the machine; `install`: the pack for it (issue #3483). */
export async function herdrRefusal(e: PluginsEdit, configured: readonly ConfiguredInstance[], missing: (machine: string) => Promise<boolean>, install?: (machine: string) => Promise<HerdrInstall>): Promise<EditRefusal | undefined> {
  for (const n of newHerdrNeeds(e, configured)) {
    try {
      if (await missing(n.machine)) return herdrRequired(n, await install?.(n.machine));
    } catch (err) {
      return { ok: false, code: 'conflict', error: `could not check that herdr is installed on ${n.machine}, which ${n.executor} needs: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  return undefined;
}
