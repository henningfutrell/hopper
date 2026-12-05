// An advisor persona kept by a plugin (issue #3293, design.md "The advisor role"): the `advisor` role. An advisor is a
// **persona** — a title, a focus (design, accessibility, security, …), a summary, the references it draws on and its
// profile, the rules it holds a subject to — and a review of one **advisor subject** (today a UI state the UI audit loop
// visited) that answers **advisor findings** in a fixed shape: the problem, why it confuses, an alternative, and a new framing when
// the concept itself is wrong. The hopper checks the persona and each review against bounds, so a plugin cannot fill
// Intake. An advisor that cannot answer gives no finding, and the work goes on. Pure.
import { z } from 'zod';
import type { UiObservation } from './ui-audit-graph.ts';

/** What an advisor looks at. More focuses are added here; `other` is any other kind of reviewer. */
export const ADVISOR_FOCUSES = ['design', 'accessibility', 'security', 'content', 'other'] as const;
export type AdvisorFocus = typeof ADVISOR_FOCUSES[number];

/** The subjects an advisor is asked about. `ui-state`: a UI state an audit slice visited. Later subjects are added here, with their caller. */
export const ADVISOR_SUBJECTS = ['ui-state'] as const;
export type AdvisorSubjectKind = typeof ADVISOR_SUBJECTS[number];

/** A source an advisor draws on: a designer, a design system, a guideline. It stays in the hopper: no issue names it. */
export interface AdvisorReference { name: string; url?: string; note?: string }

/** Who an advisor is: its title, focus, a short summary, its references, and its profile (the rules it holds a subject to). */
export interface AdvisorPersona { title: string; focus: AdvisorFocus; summary: string; references: AdvisorReference[]; profile: string[] }

/** One UI state of a UI audit target, as the browser driver saw it at the slice's last visit. */
export interface AdvisorSubject { kind: 'ui-state'; target: string; route: string; observation: UiObservation }

/**
 * One advisor finding. `rule`: a short name of what it is about (`compact-lists`). `problem`: what is wrong, shown.
 * `why`: why it confuses a person. `alternative`: what to do in its place. `reframe`: a new framing, when the concept itself
 * is wrong and a fix would only polish it.
 */
export interface AdvisorFinding { rule: string; problem: string; why: string; alternative: string; reframe?: string }

/** What an advisor answers about one subject: its findings, none when it has nothing to say. */
export interface AdvisorReview { findings: AdvisorFinding[] }

/** The port of the `advisor` role. A throw: it cannot review now, and the subject gets no finding from it. */
export interface Advisor {
  name: string;
  persona: AdvisorPersona;
  /** The subjects it reviews. Absent: `ui-state`. A subject it does not name is not given to it; `[]`: none (turned off). */
  subjects?: readonly AdvisorSubjectKind[];
  review(subject: AdvisorSubject): Promise<AdvisorReview>;
}

/** The findings of one advisor instance on one subject. */
export interface AdvisorAnswer { advisor: string; persona: AdvisorPersona; findings: AdvisorFinding[] }

/** What a pass through the advisors gives: the answer of each that found something, and why any gave none (for the log). */
export interface AdvisorPass { answers: AdvisorAnswer[]; problems: string[] }

/** The most findings one review gives, the longest text of a finding's part, and the form of a rule. */
export const MAX_ADVISOR_FINDINGS = 20;
export const MAX_FINDING_TEXT = 300;
const RULE = /^[a-z0-9][a-z0-9-]{0,39}$/;

const part = (name: string) => z.string().trim().min(1, `${name} is empty`).max(MAX_FINDING_TEXT);

export const ADVISOR_PERSONA = z.strictObject({
  title: z.string().trim().min(1, 'title is empty').max(80),
  focus: z.enum(ADVISOR_FOCUSES),
  summary: z.string().max(500),
  references: z.array(z.strictObject({ name: z.string().trim().min(1).max(100), url: z.string().url().max(500).optional(), note: z.string().max(300).optional() })).max(20),
  profile: z.array(z.string().trim().min(1).max(200)).max(50),
});

export const ADVISOR_REVIEW = z.strictObject({
  findings: z.array(z.strictObject({
    rule: z.string().regex(RULE, 'a rule is 1-40 lowercase letters, digits and -'),
    problem: part('problem'), why: part('why'), alternative: part('alternative'), reframe: part('reframe').optional(),
  })).max(MAX_ADVISOR_FINDINGS),
});

function problemOf(schema: z.ZodType, v: unknown, what: string): string | undefined {
  if (typeof v !== 'object' || v === null) return what;
  const r = schema.safeParse(v);
  if (r.success) return undefined;
  const i = r.error.issues[0]!;
  return `${what}: ${`${i.path.join('.')} ${i.message}`.trim()}`;
}

/** Why `v` is no advisor persona within bounds; undefined: it is one. */
export const advisorPersonaProblem = (v: unknown): string | undefined => problemOf(ADVISOR_PERSONA, v, 'no advisor persona');

/** Why `v` is no advisor review within bounds; undefined: it is one. */
export const advisorReviewProblem = (v: unknown): string | undefined => problemOf(ADVISOR_REVIEW, v, 'no advisor review');

/** Whether advisor `a` reviews subjects of `kind`. */
export const reviews = (a: Advisor, kind: AdvisorSubjectKind): boolean => (a.subjects ?? ['ui-state']).includes(kind);
