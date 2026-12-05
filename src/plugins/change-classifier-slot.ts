// The change classifier role's slots (issue #3294 part 7, design.md "The change classifier role"): 0..n `change-classifier`
// plugin instances, following the plugins config live (issue #356), each named after its instance; the bundled `change-kinds`
// unless the plugins config names others. One that cannot run is shown with its reason; never a boot failure. A change rule's
// `classifier` gets its instance through `classifierThrough`, guarded: one that is not there or cannot run, and an answer the
// hopper cannot use, classify the change as sensitive.
import {
  changeClassifierProblem, DEFAULT_CHANGE_CLASSIFIER, guardClassifier, unavailableClassifier, type ChangeClassifier, type GuardedClassifier,
} from '../domain/plugin-change-classifiers.ts';
import type { InstanceSpec } from '../domain/types.ts';
import type { SlotDeps } from './router-slot.ts';
import { buildOne, followSpecs, type Built } from './source-slots.ts';

/** The change classifiers a plugins config with no `changeClassifiers` section has: the bundled `change-kinds`. */
export const DEFAULT_CHANGE_CLASSIFIERS: readonly InstanceSpec[] = [{ name: DEFAULT_CHANGE_CLASSIFIER, plugin: DEFAULT_CHANGE_CLASSIFIER }];

/** The change classifiers as the plugins config names them now; one no longer named is dropped. */
export function applyChangeClassifierSpecs(slot: { built?: Built<ChangeClassifier>[] }, specs: InstanceSpec[], deps: SlotDeps): Promise<boolean> {
  return followSpecs(slot, specs, { label: 'change classifier', logger: deps.logger, build: (spec) => buildOne('change-classifier', spec, deps, { check: changeClassifierProblem }) });
}

/** The classifier the plugins config names `name`, guarded; one that is not there or cannot run classifies every change as sensitive. */
export function classifierThrough(built: readonly Built<ChangeClassifier>[], name: string): GuardedClassifier {
  const b = built.find((x) => x.spec.name === name);
  if (!b) return unavailableClassifier(name, `the change classifier ${name} is no change classifier of the plugins config`);
  if (!b.instance) return unavailableClassifier(name, `the change classifier ${name} cannot run: ${b.reason}`);
  return guardClassifier(name, b.instance);
}
