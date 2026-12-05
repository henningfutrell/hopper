// A behavior taxonomy: the names of the plugin roles and of the behavior catalogs (the UI audit checks, the Signal formats,
// the change kinds, the router's advice actions, the policy points, the gateway boundaries, the skills, the UI audit's
// harmless actions). A catalog it leaves out keeps all its entries. The hopper reads it once when
// the instance is built and checks it: it names only roles and behaviors the hopper implements; it may leave a role out
// (that role is off; not executor or taxonomy) or a catalog entry out and give each role and entry its own title. A taxonomy the check refuses is stood in for by the
// bundled default-taxonomy, with the reason shown in Plugins. This one gives the taxonomy written in its options.
//   taxonomy: { name: mine, plugin: json-taxonomy, options: { taxonomy: { roles: [...], catalogs: { ... } } } }
import type { BehaviorTaxonomy, PluginDefinition } from 'hopper/plugin';

export default {
  id: 'json-taxonomy',
  role: 'taxonomy',
  describe: 'Gives the behavior taxonomy written in its options',
  version: '1.0.0', // the plugin's own version, shown in the UI
  contract: 1, // the plugin contract it is written for (design.md "One plugin model")
  options: (z) => z.object({ taxonomy: z.record(z.string(), z.unknown()).optional() }),
  async detect(_kit, options) {
    return options.taxonomy ? { status: 'available' } : { status: 'needs-setup', reason: 'no taxonomy', command: 'set taxonomy in Plugins' };
  },
  create(_ctx, options) {
    return { taxonomy: () => options.taxonomy as unknown as BehaviorTaxonomy };
  },
} satisfies PluginDefinition<'taxonomy'>;
