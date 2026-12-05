// change-kinds (issue #3294 part 7, design.md "The change classifier role"): the bundled change classifier. It classifies a
// pull request as the built-in change kinds do (src/domain/change-kinds.ts, issue #1076): by the change rule's path and
// content rules, the most severe file wins. A change rule that names no classifier goes through it. An admin swaps it for a
// plugin of their own under its name, or adds another beside it and names that in a repository's change rule.
import { BUILTIN_CHANGE_CLASSIFIER } from '../../../domain/plugin-change-classifiers.ts';
import type { PluginDefinition } from '../../sdk.ts';

const plugin: PluginDefinition<'change-classifier', Record<string, never>> = {
  id: 'change-kinds', role: 'change-classifier', describe: 'The built-in change kinds: docs, tests, low risk, code and sensitive, by path and content rules',
  async detect() { return { status: 'available' }; },
  create() { return { ...BUILTIN_CHANGE_CLASSIFIER }; },
};

export default plugin;
