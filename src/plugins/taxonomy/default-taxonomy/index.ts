// default-taxonomy: the bundled behavior taxonomy (issue #3294), the taxonomy when the plugins config names none. It names
// every plugin role and every behavior the hopper implements, with the titles people read. It needs no setup.
import { DEFAULT_BEHAVIOR_TAXONOMY } from '../../../domain/behavior-taxonomy.ts';
import type { PluginDefinition } from '../../sdk.ts';

const defaultTaxonomy: PluginDefinition<'taxonomy', Record<string, never>> = {
  id: 'default-taxonomy',
  role: 'taxonomy',
  describe: 'Names every plugin role and every behavior the hopper implements',
  async detect() { return { status: 'available' }; },
  create() {
    return { taxonomy: () => structuredClone(DEFAULT_BEHAVIOR_TAXONOMY) };
  },
};

export default defaultTaxonomy;
