// The UI check role's slots (issue #3294 part 5, design.md "The UI check role"): 0..n `ui-check` plugin instances, following
// the plugins config live (issue #356), each named after its instance; the nine bundled checks unless the plugins config names
// others. One that cannot run is shown with its reason; never a boot failure. A check fails open: one that cannot run,
// throws or answers out of bounds gives no finding and a problem for the slice's log, and the others answer on.
import { uiCheckResultsProblem, type UiCheck, type UiCheckHit, type UiCheckVisit } from '../domain/plugin-ui-checks.ts';
import type { InstanceSpec } from '../domain/types.ts';
import { UI_AUDIT_CHECKS } from '../domain/ui-audit-settings.ts';
import type { SlotDeps } from './router-slot.ts';
import { buildOne, followSpecs, type Built } from './source-slots.ts';

/** The UI checks a plugins config with no `uiChecks` section has: each bundled check, named after it. */
export const DEFAULT_UI_CHECKS: readonly InstanceSpec[] = UI_AUDIT_CHECKS.map((c) => ({ name: c, plugin: c }));

/** The UI checks as the plugins config names them now; one no longer named is dropped. */
export function applyUiCheckSpecs(slot: { built?: Built<UiCheck>[] }, specs: InstanceSpec[], deps: SlotDeps): Promise<boolean> {
  return followSpecs(slot, specs, {
    label: 'UI check', logger: deps.logger,
    build: async (spec) => {
      const b = await buildOne('ui-check', spec, deps);
      return b.instance ? { ...b, instance: Object.create(b.instance, { name: { value: b.spec.name, enumerable: true } }) as UiCheck } : b;
    },
  });
}

/** `visit` through each check `names` names, in that order: what each found, and why any gave nothing. */
export function checkThrough(built: readonly Built<UiCheck>[], visit: UiCheckVisit, names: readonly string[]): { hits: UiCheckHit[]; problems: string[] } {
  const hits: UiCheckHit[] = [], problems: string[] = [];
  for (const name of names) {
    const b = built.find((x) => x.spec.name === name);
    if (!b) { problems.push(`check ${name} is no UI check of the plugins config`); continue; }
    if (!b.instance) { problems.push(`check ${name} cannot run: ${b.reason}`); continue; }
    let answer: unknown;
    try { answer = b.instance.inspect(structuredClone(visit)); } catch (e) { problems.push(`check ${name}: ${(e as Error).message}`); continue; }
    if (answer instanceof Promise) { answer.catch(() => undefined); problems.push(`check ${name} answered a promise: a UI check answers at once`); continue; }
    const bad = uiCheckResultsProblem(answer);
    if (bad) { problems.push(`check ${name} answered ${bad}`); continue; }
    for (const r of answer as UiCheckHit[]) hits.push({ check: name, detail: r.detail, ...(r.onFrom ? { onFrom: true } : {}) });
  }
  return { hits, problems };
}
