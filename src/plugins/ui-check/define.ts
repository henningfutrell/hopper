// The bundled UI checks (issue #3294 part 5, design.md "The UI check role"): the nine mechanical checks of the UI audit loop
// (issue #3232), each a built-in plugin of the `ui-check` role named after its check, so an admin turns one off, swaps it for
// a plugin of their own or adds another beside it in Plugins → UI checks, with no core change. Each needs no setup. Every
// check but `broken-link` finds nothing on a page that is not there (`pageMissing`).
import { pageMissing, type UiCheckResult, type UiCheckVisit } from '../../domain/plugin-ui-checks.ts';
import type { PluginDefinition } from '../sdk.ts';

/** A bundled UI check with no options: `id`, its line, and what it finds on a page that is there. */
export function uiCheckPlugin(id: string, describe: string, inspect: (v: UiCheckVisit) => UiCheckResult[]): PluginDefinition<'ui-check', Record<string, never>> {
  return {
    id, role: 'ui-check', describe,
    async detect() { return { status: 'available' }; },
    create(ctx) {
      return { name: ctx.instanceName, inspect: (v) => (pageMissing(v.observation) ? [] : inspect(v)) };
    },
  };
}

/** Each text as a result. */
export const found = (details: readonly string[]): UiCheckResult[] => details.map((detail) => ({ detail }));
