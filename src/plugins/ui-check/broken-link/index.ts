// broken-link (issue #3294 part 5): a bundled UI check. A link that leads to a page that is not there (404, 410), on the page
// that holds the link. The only bundled check that looks at a page that is not there.
import { pageMissing } from '../../../domain/plugin-ui-checks.ts';
import type { PluginDefinition } from '../../sdk.ts';

const brokenLink: PluginDefinition<'ui-check', Record<string, never>> = {
  id: 'broken-link', role: 'ui-check', describe: 'Finds a link that leads to a page that is not there',
  async detect() { return { status: 'available' }; },
  create(ctx) {
    return {
      name: ctx.instanceName,
      inspect: ({ state, observation: o }) => (pageMissing(o) && state.via
        ? [{ detail: `${state.via.action.selector} leads to ${state.route}, which answers ${o.status}`, onFrom: true }] : []),
    };
  },
};

export default brokenLink;
