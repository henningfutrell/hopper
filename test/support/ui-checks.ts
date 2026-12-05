// The bundled UI checks (issue #3294 part 5), built as the plugin host builds them with no `uiChecks` section, for tests of
// the UI findings and the slice fold that need no host.
import { z } from 'zod';
import type { UiCheck, UiInspect } from '../../src/domain/plugin-ui-checks.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import type { Built } from '../../src/plugins/source-slots.ts';
import { checkThrough, DEFAULT_UI_CHECKS } from '../../src/plugins/ui-check-slot.ts';

/** Each bundled check, built with its default options and named after its check. */
export function bundledUiChecks(): Built<UiCheck>[] {
  return DEFAULT_UI_CHECKS.map((spec) => {
    const def = BUILTIN_PLUGINS.find((p) => p.id === spec.plugin && p.role === 'ui-check')!;
    const options: unknown = def.options ? def.options(z as never).parse({}) : {};
    const instance = def.create({ instanceName: spec.name } as never, options) as UiCheck;
    return { spec, detection: { status: 'available' }, plugin: def.id, instance };
  });
}

/** An inspector over the bundled checks. */
export const bundledInspect = (): UiInspect => {
  const built = bundledUiChecks();
  return (visit, names) => checkThrough(built, visit, names);
};
