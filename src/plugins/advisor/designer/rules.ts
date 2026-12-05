// The designer advisor's rules (issue #3293, design.md "The advisor role"): its default profile — compact lists, minimal
// scrolling, correct scaling, restrained styling and no yellow —, each judged on what a browser driver saw of one page, and
// each answered as an advisor finding: the problem, why it confuses, an alternative, and a new framing when the page is far past a bound.
// A page a driver measured nothing of (no height, no colors) is judged only on what it saw. Pure.
import type { AdvisorFinding } from '../../../domain/plugin-advisors.ts';
import type { UiObservation } from '../../../domain/ui-audit-graph.ts';

/** The color families a profile may avoid, by hue. */
export const COLOR_FAMILIES = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink'] as const;
export type ColorFamily = typeof COLOR_FAMILIES[number];

/** The profile the rules judge a page by: each rule on or off, and its bound. */
export interface DesignProfile {
  compactLists: boolean; maxListItems: number;
  minimalScrolling: boolean; maxScreens: number;
  correctScaling: boolean;
  restrainedStyling: boolean; maxColors: number;
  avoidColors: ColorFamily[];
}

/** A page this many times past a bound gets a new framing: a fix would only polish a concept that is wrong. */
const FAR = 3;

/** The hue family of a `#rrggbb` color; none for a gray, a near white or a near black, or no color. */
export function colorFamilyOf(hex: string): ColorFamily | undefined {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return undefined;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x!, 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d < 0.15 || l < 0.12 || l > 0.95) return undefined;
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if (h < 15 || h >= 345) return 'red';
  if (h < 40) return 'orange';
  if (h < 70) return 'yellow';
  if (h < 170) return 'green';
  if (h < 255) return 'blue';
  if (h < 300) return 'purple';
  return 'pink';
}

/** The designer's findings on one page, by its profile. */
export function designFindingsOf(o: UiObservation, p: DesignProfile): AdvisorFinding[] {
  const out: AdvisorFinding[] = [];
  const items = o.elements.filter((e) => e.kind === 'link' || e.kind === 'button').length;
  if (p.compactLists && items > p.maxListItems) {
    out.push({
      rule: 'compact-lists',
      problem: `The page shows ${items} links and buttons at once; the profile keeps a page to ${p.maxListItems}.`,
      why: 'A person must scan the whole page to find the one item they came for, and similar rows blur together.',
      alternative: 'Show a compact list: one short line per item, related items grouped, and a search, a filter or pages for the rest.',
      ...(items > p.maxListItems * FAR ? { reframe: 'Ask what a person comes to this page to do, and show that first; this page is a catalog where a task was wanted.' } : {}),
    });
  }
  const screens = o.pageHeight !== undefined && o.viewportHeight ? o.pageHeight / o.viewportHeight : undefined;
  if (p.minimalScrolling && screens !== undefined && screens > p.maxScreens) {
    out.push({
      rule: 'minimal-scrolling',
      problem: `The page is ${screens.toFixed(1)} screens tall; the profile keeps a page to ${p.maxScreens}.`,
      why: 'What is below the first screens is seldom seen, and a person loses the context of the top while they scroll.',
      alternative: 'Put the main action and the summary in the first screen; move the details into tabs, a collapsed section or a page of their own.',
      ...(screens > p.maxScreens * FAR ? { reframe: 'Split the page by the tasks it serves: it holds several pages\' work in one.' } : {}),
    });
  }
  if (p.correctScaling && o.overflowX) {
    out.push({
      rule: 'correct-scaling',
      problem: 'The page is wider than its viewport: a part of it is cut off or needs a sideways scroll.',
      why: 'A person does not expect to scroll sideways, so the cut-off part is missed, and on a small screen the page is hard to use.',
      alternative: 'Let the layout wrap or stack at this width, use relative widths, and let wide tables scroll inside their own box.',
    });
  }
  const colors = o.colors ?? [];
  const tinted = colors.filter((c) => colorFamilyOf(c) !== undefined);
  if (p.restrainedStyling && tinted.length > p.maxColors) {
    out.push({
      rule: 'restrained-styling',
      problem: `The page shows ${tinted.length} different colored tints; the profile keeps a page to ${p.maxColors}.`,
      why: 'When many things are colored, color stops meaning anything, and the page looks busy and hard to trust.',
      alternative: 'Use neutral grays for most of the page, one accent color for the main action, and status colors only for status.',
    });
  }
  for (const family of p.avoidColors) {
    const hit = colors.find((c) => colorFamilyOf(c) === family);
    if (!hit) continue;
    out.push({
      rule: 'avoid-colors',
      problem: `The page uses ${family} (${hit}), which the profile avoids.`,
      why: `The profile keeps ${family} out of the design: it reads poorly on light backgrounds and draws the eye like a warning.`,
      alternative: 'Use the theme\'s neutral or accent color in its place, and keep warning colors for real warnings.',
    });
  }
  return out;
}
