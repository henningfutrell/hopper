// never-enabled (issue #3294 part 5): a bundled UI check. A control seen disabled on every visit of its page, once the page
// had `visits` visits (default 3): a constraint found.
import { pageMissing } from '../../../domain/plugin-ui-checks.ts';
import type { PluginDefinition } from '../../sdk.ts';

/** A control seen disabled on this many visits, every one, is a constraint found. */
export const NEVER_ENABLED_VISITS = 3;

const neverEnabled: PluginDefinition<'ui-check', { visits: number }> = {
  id: 'never-enabled', role: 'ui-check', describe: 'Finds a control seen disabled on every visit of its page',
  options: (z) => z.strictObject({
    visits: z.number().int().min(1).max(100).default(NEVER_ENABLED_VISITS).meta({ description: 'the visits a control must be disabled on, every one' }),
  }),
  async detect() { return { status: 'available' }; },
  create(ctx, o) {
    return {
      name: ctx.instanceName,
      inspect: ({ state, observation }) => (pageMissing(observation) || state.visits < o.visits ? []
        : state.neverEnabled.map((s) => ({ detail: `${s} was never enabled in ${state.visits} visits` }))),
    };
  },
};

export default neverEnabled;
