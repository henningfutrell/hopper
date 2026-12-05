// A change classifier: what kind of change a pull request is, which says the merge gate it takes. A repository's change
// rule names the instance in `classifier`. This one reads no lines: each file is the kind of the first path prefix that
// matches it (most severe first), else code; the pull request is the kind of its most severe file. It answers at once and
// does no I/O.
//   changeClassifiers: [ { name: change-kinds, plugin: change-kinds }, { name: prefixes, plugin: path-prefixes, options: { docs: [site/] } } ]
//   Yolo mode → change rules: { "repos": { "owner/site": { "classifier": "prefixes" } } }
import type { ChangeKind, PluginDefinition } from 'hopper/plugin';

/** From the lightest to the most severe. */
const ORDER: ChangeKind[] = ['docs', 'tests', 'low_risk', 'code', 'sensitive'];

export default {
  id: 'path-prefixes',
  role: 'change-classifier',
  describe: 'Classifies a change by the path prefixes of its files, with no read of their lines',
  version: '1.0.0', // the plugin's own version, shown in the UI
  contract: 1, // the plugin contract it is written for (design.md "One plugin model")
  options: (z) => z.object({
    docs: z.array(z.string().min(1)).default(['docs/']),
    tests: z.array(z.string().min(1)).default(['test/']),
    lowRisk: z.array(z.string().min(1)).default([]),
    sensitive: z.array(z.string().min(1)).default(['.github/']),
  }),
  async detect() {
    return { status: 'available' };
  },
  create(_ctx, options) {
    const prefixes: Record<ChangeKind, string[]> = { docs: options.docs, tests: options.tests, low_risk: options.lowRisk, code: [], sensitive: options.sensitive };
    const kindOf = (file: string): ChangeKind => [...ORDER].reverse().find((k) => prefixes[k].some((p) => file.startsWith(p))) ?? 'code';
    return {
      contentNeeded: () => [],
      classify(_rule, files) {
        const kind = files.map(kindOf).reduce((a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a), 'docs');
        return { kind, why: files.filter((f) => kindOf(f) === kind).slice(0, 5).map((f) => `${f}: ${kind} by its path prefix`) };
      },
    };
  },
} satisfies PluginDefinition<'change-classifier'>;
