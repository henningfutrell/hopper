// Issue #3293: the built-in designer advisor. Its persona and its profile are its options, each with a default: compact
// lists, minimal scrolling, correct scaling, restrained styling, and no yellow. Each rule says the problem, why it confuses
// and an alternative; a page far past a rule's bound gets a new framing too. Each rule can be turned off, and so can the
// advisor.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Advisor } from '../../src/domain/plugin-advisors.ts';
import { advisorPersonaProblem, advisorReviewProblem } from '../../src/domain/plugin-advisors.ts';
import type { UiElement, UiObservation } from '../../src/domain/ui-audit-graph.ts';
import { designerPlugin, type DesignerOptions } from '../../src/plugins/advisor/designer/index.ts';
import { colorFamilyOf } from '../../src/plugins/advisor/designer/rules.ts';
import { fakeKit } from './support.ts';

const options = (over: Partial<DesignerOptions> = {}): DesignerOptions => designerPlugin.options!(z).parse(over) as DesignerOptions;
const advisor = (over: Partial<DesignerOptions> = {}): Advisor =>
  designerPlugin.create({ instanceName: 'designer' } as never, options(over)) as Advisor;

const links = (n: number): UiElement[] => Array.from({ length: n }, (_, i) => ({ selector: `a:nth-of-type(${i + 1})`, kind: 'link' as const, name: `Item ${i}`, href: `https://app.example.test/items/${i}`, enabled: true }));
const page = (over: Partial<UiObservation> = {}): UiObservation => ({
  url: 'https://app.example.test/items', status: 200, title: 'Items', loadMs: 5, elements: links(3), consoleErrors: [], failedRequests: [], overflowX: false, a11y: [],
  pageHeight: 800, viewportHeight: 800, colors: ['#111111', '#ffffff', '#2563eb'], ...over,
});
const rules = async (a: Advisor, o: UiObservation): Promise<string[]> =>
  (await a.review({ kind: 'ui-state', target: 'app', route: '/items', observation: o })).findings.map((f) => f.rule);

describe('the designer advisor (issue #3293)', () => {
  it('is available, and its default persona names its references and its profile', async () => {
    expect(await designerPlugin.detect(fakeKit(), options())).toMatchObject({ status: 'available' });
    const p = advisor().persona;
    expect(advisorPersonaProblem(p)).toBeUndefined();
    expect(p).toMatchObject({ title: 'Product designer', focus: 'design' });
    expect(p.references.map((r) => r.url)).toEqual(['https://x.com/heydamir', 'https://x.com/shadcn']);
    expect(p.profile).toEqual(expect.arrayContaining([expect.stringMatching(/compact lists/), expect.stringMatching(/scrolling/), expect.stringMatching(/scal/), expect.stringMatching(/yellow/)]));
  });

  it('a calm page gets no finding', async () => {
    expect(await rules(advisor(), page())).toEqual([]);
  });

  it('finds a long list, a long scroll, a page wider than its viewport, too many colors, and yellow', async () => {
    // Thirteen tints; grays do not count against restrained styling.
    const many = ['#2563eb', '#1d4ed8', '#3b82f6', '#16a34a', '#15803d', '#22c55e', '#dc2626', '#b91c1c', '#9333ea', '#7e22ce', '#db2777', '#be185d', '#0891b2', '#777777', '#eeeeee'];
    const r = await advisor().review({ kind: 'ui-state', target: 'app', route: '/items', observation: page({ elements: links(60), pageHeight: 4000, overflowX: true, colors: [...many, '#ffd400'] }) });
    expect(advisorReviewProblem(r)).toBeUndefined();
    expect(r.findings.map((f) => f.rule).sort()).toEqual(['avoid-colors', 'compact-lists', 'correct-scaling', 'minimal-scrolling', 'restrained-styling']);
    const list = r.findings.find((f) => f.rule === 'compact-lists')!;
    expect(list.problem).toMatch(/60 links and buttons/);
    expect(list.why).not.toBe('');
    expect(list.alternative).not.toBe('');
    expect(r.findings.find((f) => f.rule === 'avoid-colors')!.problem).toMatch(/yellow \(#ffd400\)/);
  });

  it('a page far past a bound gets a new framing, not only a fix', async () => {
    const r = await advisor().review({ kind: 'ui-state', target: 'app', route: '/items', observation: page({ elements: links(200) }) });
    expect(r.findings[0]).toMatchObject({ rule: 'compact-lists', reframe: expect.stringMatching(/what a person comes/) });
  });

  it('each bound and each rule is a knob, and the advisor can be turned off', async () => {
    const o = page({ elements: links(30), pageHeight: 2000, colors: ['#ff7a00'] });
    expect(await rules(advisor(), o)).toEqual([]);
    expect((await rules(advisor({ maxListItems: 20, maxScreens: 2, avoidColors: ['orange'] }), o)).sort()).toEqual(['avoid-colors', 'compact-lists', 'minimal-scrolling']);
    expect(await rules(advisor({ maxListItems: 20, compactLists: false }), o)).toEqual([]);
    expect(await rules(advisor({ avoidColors: [] }), page({ colors: ['#ffd400'] }))).toEqual([]);
    expect(await rules(advisor({ correctScaling: false }), page({ overflowX: true }))).toEqual([]);
    expect(advisor({ enabled: false }).subjects).toEqual([]);
    expect(await designerPlugin.detect(fakeKit(), options({ enabled: false }))).toMatchObject({ status: 'available', detail: expect.stringMatching(/off/) });
  });

  it('a page a driver measured nothing of (no height, no colors) is judged only on what it saw', async () => {
    const { pageHeight: _h, viewportHeight: _v, colors: _c, ...bare } = page({ elements: links(60) });
    expect(await rules(advisor(), bare)).toEqual(['compact-lists']);
  });
});

describe('a color\'s family', () => {
  it('names the hue of a saturated color, and none for a gray, a white or a black', () => {
    expect(colorFamilyOf('#ffd400')).toBe('yellow');
    expect(colorFamilyOf('#facc15')).toBe('yellow');
    expect(colorFamilyOf('#ff7a00')).toBe('orange');
    expect(colorFamilyOf('#dc2626')).toBe('red');
    expect(colorFamilyOf('#16a34a')).toBe('green');
    expect(colorFamilyOf('#2563eb')).toBe('blue');
    expect(colorFamilyOf('#9333ea')).toBe('purple');
    expect(colorFamilyOf('#db2777')).toBe('pink');
    expect(colorFamilyOf('#777777')).toBeUndefined();
    expect(colorFamilyOf('#ffffff')).toBeUndefined();
    expect(colorFamilyOf('not a color')).toBeUndefined();
  });
});
