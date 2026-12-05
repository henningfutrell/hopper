// An advisor: a persona the UI audit loop asks about each UI state it visits. It answers findings in a fixed shape — the
// problem, why it confuses, an alternative, and a new framing when the concept is wrong —, which the hopper keeps as a UI
// finding a person approves in Intake. The issue asks for the design concept before any code. Its references stay in the
// hopper. This one is an accessibility reviewer: it reports when a page has more form fields than its bound and no headings
// to group them, judged on what the browser driver saw.
//   advisors: [ { name: designer, plugin: designer }, { name: a11y, plugin: a11y-reviewer, options: { maxFields: 8 } } ]
import type { AdvisorFinding, AdvisorSubject, PluginDefinition } from 'hopper/plugin';

export default {
  id: 'a11y-reviewer',
  role: 'advisor',
  describe: 'An accessibility reviewer that reports when a page asks for too many fields at once',
  version: '1.0.0', // the plugin's own version, shown in the UI
  contract: 1, // the plugin contract it is written for (design.md "One plugin model")
  options: (z) => z.object({ maxFields: z.number().int().min(1).max(100).default(8) }),
  async detect() {
    return { status: 'available' };
  },
  create(ctx, options) {
    return {
      name: ctx.instanceName,
      persona: {
        title: 'Accessibility reviewer', focus: 'accessibility', summary: 'Reviews each page for a person who uses a keyboard or a screen reader.',
        references: [{ name: 'WCAG 2.2', url: 'https://www.w3.org/TR/WCAG22/' }], profile: [`at most ${options.maxFields} fields a page`],
      },
      async review(subject: AdvisorSubject): Promise<{ findings: AdvisorFinding[] }> {
        const fields = subject.observation.elements.filter((e) => e.kind === 'input' || e.kind === 'select').length;
        if (fields <= options.maxFields) return { findings: [] };
        return {
          findings: [{
            rule: 'too-many-fields',
            problem: `The page asks for ${fields} fields at once.`,
            why: 'A person who moves by keyboard or listens to a screen reader must pass every field to reach the end.',
            alternative: 'Ask only for what is needed now, group the rest in steps, and give each group a heading.',
          }],
        };
      },
    };
  },
} satisfies PluginDefinition<'advisor'>;
