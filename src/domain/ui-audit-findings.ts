// UI findings (issue #3232, design.md "UI audit loop"): what one visit of a UI state shows wrong — console errors, failed
// requests, a request the configured user lacks the role for, a broken link, a dead end, accessibility and layout problems,
// a slow state, a control never enabled — each with a **finding key** that names the target, the check, the state and a hash
// of what it found with its numbers folded, so the same broken button is one finding however often it is seen. A finding is
// a pending **Signal** of the `ui-audit` source (`uiFindingSignalOf`): it goes through Intake as a request card, as a signed
// webhook's does. Its text is scrubbed: no query string, fragment or long token, and no page text but the control's name.
// Issue #3293: an advisor plugin's findings on a state are UI findings of the `advisor` check, whose Signal shows the problem,
// explains it, offers an alternative (and a new framing), and asks for the design concept before any code. Pure.
import { createHash } from 'node:crypto';
import type { AdvisorAnswer, AdvisorFocus } from './plugin-advisors.ts';
import type { UiObservation, UiState } from './ui-audit-graph.ts';
import type { UiAuditCheck } from './ui-audit-settings.ts';
import type { SignalDraft } from './signals.ts';

/** What a finding is of: one of the target's checks, or an advisor plugin's finding (issue #3293). */
export type UiFindingCheck = UiAuditCheck | 'advisor';

/** An advisor finding's own parts: the advisor instance's name, its persona's title, focus and profile, and the finding itself, each scrubbed. */
export interface UiAdvisorFinding {
  name: string; title: string; focus: AdvisorFocus; profile: string[];
  rule: string; problem: string; why: string; alternative: string; reframe?: string;
}

export interface UiFinding {
  key: string;
  target: string;
  check: UiFindingCheck;
  /** The state it is about, and its route: for a broken link, the state that holds the link. */
  stateId: string;
  route: string;
  /** What was found, scrubbed, at most 300 characters. */
  detail: string;
  /** How to reach it: the action and the state it was first reached from. */
  path?: string;
  /** For the `advisor` check: the advisor finding (issue #3293). */
  advisor?: UiAdvisorFinding;
}

/** What `findingsOf` needs besides the visit: the target, its checks, its slow bound, and how many actions the guard allows here. */
export interface FindingContext { target: string; checks: readonly UiAuditCheck[]; slowMs: number; allowedActions: number }

/** A control seen disabled on this many visits, every one, is a constraint found. */
export const NEVER_ENABLED_VISITS = 3;

/** Text with no query string, fragment, long token or e-mail address, at most 300 characters. */
export function scrub(text: string): string {
  return text.replace(/([a-z]+:\/\/[^\s?#]*)[?#][^\s]*/gi, '$1')
    .replace(/[^\s@]+@[^\s@]+\.[a-z]{2,}/gi, '<email>')
    .replace(/[A-Za-z0-9+/_=-]{24,}/g, '<token>')
    .slice(0, 300);
}
/** What makes two findings one: the text with numbers and hashed asset names folded. */
const shapeOf = (text: string): string => text.toLowerCase().replace(/-[0-9a-z]{4,}\.(js|css)/g, '.$1').replace(/\d+/g, '#');
const hash16 = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);
const pathOf = (state: Pick<UiState, 'via'>): string | undefined => (state.via ? `${state.via.action.verb} ${state.via.action.selector} from ${state.via.from}` : undefined);

export function findingsOf(state: UiState, obs: UiObservation, ctx: FindingContext): UiFinding[] {
  const out: UiFinding[] = [];
  const on = (c: UiAuditCheck): boolean => ctx.checks.includes(c);
  const path = pathOf(state);
  const add = (check: UiAuditCheck, detail: string, at: { stateId: string; route: string } = { stateId: state.id, route: state.route }): void => {
    const d = scrub(detail);
    const key = `ui-audit:${ctx.target}:${check}:${at.stateId}:${hash16(shapeOf(d))}`;
    if (!out.some((f) => f.key === key)) out.push({ key, target: ctx.target, check, ...at, detail: d, ...(path ? { path } : {}) });
  };
  if (obs.status === 404 || obs.status === 410) {
    if (on('broken-link') && state.via) add('broken-link', `${state.via.action.selector} leads to ${state.route}, which answers ${obs.status}`, { stateId: state.via.from, route: state.via.from });
    return out;
  }
  if (on('failed-request') && (obs.status >= 500 || obs.status === 0)) add('failed-request', `the page answers ${obs.status}`);
  if (on('needs-role') && (obs.status === 401 || obs.status === 403)) add('needs-role', `the page answers ${obs.status}: the configured user lacks the role`);
  if (on('console-error')) for (const e of obs.consoleErrors) add('console-error', e);
  for (const r of obs.failedRequests) {
    if (r.status === 401 || r.status === 403) { if (on('needs-role')) add('needs-role', `${r.url} answers ${r.status}`); }
    else if (on('failed-request')) add('failed-request', `${r.url} answers ${r.status}`);
  }
  if (on('accessibility')) {
    for (const a of obs.a11y) add('accessibility', `${a.rule}: ${a.selector}`);
    for (const e of obs.elements) if ((e.kind === 'button' || e.kind === 'link') && e.name.trim() === '') add('accessibility', `a ${e.kind} with no accessible name: ${e.selector}`);
  }
  if (on('layout') && obs.overflowX) add('layout', 'the page is wider than its viewport');
  if (on('slow-state') && obs.loadMs > ctx.slowMs) add('slow-state', `the page took more than ${ctx.slowMs} ms`);
  if (on('dead-end') && ctx.allowedActions === 0) add('dead-end', 'the page offers no action the explorer may take');
  if (on('never-enabled') && state.visits >= NEVER_ENABLED_VISITS) for (const s of state.neverEnabled) add('never-enabled', `${s} was never enabled in ${state.visits} visits`);
  return out;
}

/** The most profile lines an advisor finding carries. */
const MAX_PROFILE = 10;

/**
 * The advisor findings of each advisor on one UI state as UI findings of the `advisor` check (issue #3293): one per advisor,
 * rule and problem, its key's hash of those with numbers folded, so the same finding on a page whose counts change is one.
 */
export function advisorFindingsOf(target: string, state: Pick<UiState, 'id' | 'route' | 'via'>, answers: readonly AdvisorAnswer[]): UiFinding[] {
  const out: UiFinding[] = [], path = pathOf(state);
  for (const a of answers) {
    for (const f of a.findings) {
      const problem = scrub(f.problem);
      const key = `ui-audit:${target}:advisor:${state.id}:${hash16(shapeOf(`${a.advisor}|${f.rule}|${problem}`))}`;
      if (out.some((x) => x.key === key)) continue;
      out.push({
        key, target, check: 'advisor', stateId: state.id, route: state.route, detail: problem, ...(path ? { path } : {}),
        advisor: {
          name: a.advisor, title: scrub(a.persona.title), focus: a.persona.focus, profile: a.persona.profile.slice(0, MAX_PROFILE).map(scrub),
          rule: f.rule, problem, why: scrub(f.why), alternative: scrub(f.alternative), ...(f.reframe ? { reframe: scrub(f.reframe) } : {}),
        },
      });
    }
  }
  return out;
}

/** The line of every advisor finding that asks for the design concept before any code (issue #3293). */
export const CONCEPT_FIRST = 'Concept first: write the design concept (the problem, why it confuses, the alternative or the new framing) and wait until a person accepts it. Change no code before that.';

/** An advisor finding's lines. Its persona's references stay in the hopper: an issue names no person. */
const advisorLines = (a: UiAdvisorFinding): string[] => [
  `Advisor: ${a.name} (${a.title}, ${a.focus})`, `Rule: ${a.rule}`, `Problem: ${a.problem}`, `Why it confuses: ${a.why}`, `Alternative: ${a.alternative}`,
  ...(a.reframe ? [`New framing: ${a.reframe}`] : []), ...(a.profile.length ? [`Profile: ${a.profile.join('; ')}`] : []), CONCEPT_FIRST,
];

/** A finding as a Signal: pending (a request card), linked to its target (`service`, `ui:<target>`), its route its URL. */
export function uiFindingSignalOf(f: UiFinding, baseUrl: string): SignalDraft {
  const found = f.advisor ? advisorLines(f.advisor) : [`Found: ${f.detail}`];
  const text = [`Check: ${f.check}`, `Route: ${f.route}`, ...found, ...(f.path ? [`Path: ${f.path}`] : [])].join('\n');
  const summary = f.advisor ? `UI audit: advisor ${f.advisor.name} on ${f.route}` : `UI audit: ${f.check} on ${f.route}`;
  return {
    key: f.key, sourceType: 'ui-audit', source: f.target, summary, url: `${baseUrl}${f.route === '/' ? '' : f.route}`,
    links: [{ kind: 'service', ref: `ui:${f.target}` }],
    payload: { labels: ['ui-audit', `ui-audit:${f.check}`], text },
    provenance: { author: 'ui-audit' }, trust: 'pending', priority: 50, hot: false, wait: false,
  };
}
