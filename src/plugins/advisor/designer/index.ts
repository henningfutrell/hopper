// designer (issue #3293, design.md "The advisor role"): the built-in advisor, and the one the plugins config has by default.
// A product designer's persona — its references and its profile — and a review of each UI state the UI audit loop visits by
// that profile (`rules.ts`): compact lists, minimal scrolling, correct scaling, restrained styling and no yellow. Every part
// is an option with a default, so an admin changes the persona, turns a rule off or moves its bound in Plugins → Advisors,
// adds another advisor beside it, or removes it. Its references stay in the hopper: no issue names a person.
import type { Advisor, AdvisorPersona, AdvisorReference } from '../../../domain/plugin-advisors.ts';
import type { PluginDefinition } from '../../sdk.ts';
import { COLOR_FAMILIES, designFindingsOf, type ColorFamily, type DesignProfile } from './rules.ts';

export interface DesignerOptions extends DesignProfile {
  enabled: boolean; title: string; summary: string; references: AdvisorReference[];
}

/** The designers and the design system the default persona draws on. */
export const DEFAULT_REFERENCES: AdvisorReference[] = [
  { name: 'Damir', url: 'https://x.com/heydamir', note: 'calm, compact product interfaces' },
  { name: 'shadcn', url: 'https://x.com/shadcn', note: 'shadcn/ui conventions: composable primitives, restrained styling, accessible defaults' },
];

/** The profile as the persona says it: one line per rule that is on. */
function profileOf(o: DesignerOptions): string[] {
  return [
    ...(o.compactLists ? [`compact lists: at most ${o.maxListItems} links and buttons a page`] : []),
    ...(o.minimalScrolling ? [`minimal scrolling: at most ${o.maxScreens} screens a page`] : []),
    ...(o.correctScaling ? ['correct scaling: never wider than the viewport'] : []),
    ...(o.restrainedStyling ? [`restrained styling: at most ${o.maxColors} tints a page`] : []),
    ...(o.avoidColors.length ? [`no ${o.avoidColors.join(', no ')}`] : []),
  ];
}

export const designerPlugin: PluginDefinition<'advisor', DesignerOptions> = {
  id: 'designer',
  role: 'advisor',
  describe: 'A product designer\'s persona that reviews each page the UI audit loop visits: compact lists, minimal scrolling, correct scaling, no yellow',
  options: (z) => z.strictObject({
    enabled: z.boolean().default(true).meta({ description: 'off: it reviews nothing, and stays in the config' }),
    title: z.string().trim().min(1).max(80).default('Product designer').meta({ description: 'the persona\'s title, in each finding' }),
    summary: z.string().max(500).default('Reviews each page as a product designer: compact, calm, scaled to the screen, and built from a few composable, accessible parts.')
      .meta({ description: 'who the persona is, in a sentence' }),
    references: z.array(z.strictObject({ name: z.string().trim().min(1).max(100), url: z.string().url().max(500).optional(), note: z.string().max(300).optional() }))
      .max(20).default(DEFAULT_REFERENCES).meta({ description: 'the designers and design systems the persona draws on (JSON: name, url, note); never written to an issue' }),
    compactLists: z.boolean().default(true).meta({ description: 'report when a page shows more links and buttons than maxListItems' }),
    maxListItems: z.number().int().min(5).max(1000).default(40),
    minimalScrolling: z.boolean().default(true).meta({ description: 'report when a page is taller than maxScreens viewports' }),
    maxScreens: z.number().min(1).max(50).default(3),
    correctScaling: z.boolean().default(true).meta({ description: 'report when a page is wider than its viewport' }),
    restrainedStyling: z.boolean().default(true).meta({ description: 'report when a page shows more tints than maxColors (grays do not count)' }),
    maxColors: z.number().int().min(2).max(64).default(12),
    avoidColors: z.array(z.enum(COLOR_FAMILIES)).max(COLOR_FAMILIES.length).default(['yellow'])
      .meta({ description: `the color families a page should not use: ${COLOR_FAMILIES.join(', ')}; empty: none` }),
  }),
  async detect(_kit, o) {
    if (!o.enabled) return { status: 'available', detail: 'off: enabled is false, so it reviews nothing' };
    return { status: 'available', detail: `${o.title}: ${profileOf(o).join('; ') || 'no rule on'}` };
  },
  create(ctx, o): Advisor {
    const persona: AdvisorPersona = { title: o.title, focus: 'design', summary: o.summary, references: o.references, profile: profileOf(o) };
    const profile: DesignProfile = { ...o, avoidColors: [...new Set<ColorFamily>(o.avoidColors)] };
    return {
      name: ctx.instanceName,
      persona,
      subjects: o.enabled ? ['ui-state'] : [],
      async review(subject) { return { findings: designFindingsOf(subject.observation, profile) }; },
    };
  },
};

export default designerPlugin;
