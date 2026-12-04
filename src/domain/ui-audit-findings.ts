// UI findings (issue #3232, design.md "UI audit loop"): what one visit of a UI state shows wrong — console errors, failed
// requests, a request the configured user lacks the role for, a broken link, a dead end, accessibility and layout problems,
// a slow state, a control never enabled — each with a **finding key** that names the target, the check, the state and a hash
// of what it found with its numbers folded, so the same broken button is one finding however often it is seen. A finding is
// a pending **Signal** of the `ui-audit` source (`uiFindingSignalOf`): it goes through Intake as a request card, as a signed
// webhook's does. Its text is scrubbed: no query string, fragment or long token, and no page text but the control's name. Pure.
import { createHash } from 'node:crypto';
import type { UiObservation, UiState } from './ui-audit-graph.ts';
import type { UiAuditCheck } from './ui-audit-settings.ts';
import type { SignalDraft } from './signals.ts';

export interface UiFinding {
  key: string;
  target: string;
  check: UiAuditCheck;
  /** The state it is about, and its route: for a broken link, the state that holds the link. */
  stateId: string;
  route: string;
  /** What was found, scrubbed, at most 300 characters. */
  detail: string;
  /** How to reach it: the action and the state it was first reached from. */
  path?: string;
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

export function findingsOf(state: UiState, obs: UiObservation, ctx: FindingContext): UiFinding[] {
  const out: UiFinding[] = [];
  const on = (c: UiAuditCheck): boolean => ctx.checks.includes(c);
  const path = state.via ? `${state.via.action.verb} ${state.via.action.selector} from ${state.via.from}` : undefined;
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

/** A finding as a Signal: pending (a request card), linked to its target (`service`, `ui:<target>`), its route its URL. */
export function uiFindingSignalOf(f: UiFinding, baseUrl: string): SignalDraft {
  const text = [`Check: ${f.check}`, `Route: ${f.route}`, `Found: ${f.detail}`, ...(f.path ? [`Path: ${f.path}`] : [])].join('\n');
  return {
    key: f.key, sourceType: 'ui-audit', source: f.target, summary: `UI audit: ${f.check} on ${f.route}`, url: `${baseUrl}${f.route === '/' ? '' : f.route}`,
    links: [{ kind: 'service', ref: `ui:${f.target}` }],
    payload: { labels: ['ui-audit', `ui-audit:${f.check}`], text },
    provenance: { author: 'ui-audit' }, trust: 'pending', priority: 50, hot: false, wait: false,
  };
}
