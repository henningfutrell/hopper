// A UI check: what the UI audit loop looks for on each visit of a UI state. It answers what it finds wrong there, each a short
// text, which the hopper scrubs and keeps as a UI finding a person approves in Intake. It answers at once and does no I/O: a
// check that must read or ask something is an advisor. A target runs it when its `checks` names the instance. This one
// reports a page with no title, or a title longer than its bound.
//   uiChecks: [ { name: console-error, plugin: console-error }, …, { name: title, plugin: title-check, options: { maxLength: 70 } } ]
//   UI audit target: checks: [console-error, failed-request, title]
import type { PluginDefinition, UiCheckResult, UiCheckVisit } from 'hopper/plugin';

export default {
  id: 'title-check',
  role: 'ui-check',
  describe: 'Reports a page with no title, or a title longer than its bound',
  version: '1.0.0', // the plugin's own version, shown in the UI
  contract: 1, // the plugin contract it is written for (design.md "One plugin model")
  options: (z) => z.object({ maxLength: z.number().int().min(10).max(500).default(70) }),
  async detect() {
    return { status: 'available' };
  },
  create(ctx, options) {
    return {
      name: ctx.instanceName,
      inspect(visit: UiCheckVisit): UiCheckResult[] {
        const o = visit.observation;
        if (o.status < 200 || o.status >= 400) return [];
        const title = o.title.trim();
        if (title === '') return [{ detail: 'the page has no title' }];
        return title.length > options.maxLength ? [{ detail: `the page title is longer than ${options.maxLength} characters` }] : [];
      },
    };
  },
} satisfies PluginDefinition<'ui-check'>;
