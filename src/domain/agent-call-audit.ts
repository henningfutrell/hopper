// The agent-call audit (issue #3322, design.md "The agent-call audit"): one view of every agent-call record, from every part
// of the hopper — job agents, watcher runs, conductor turns, question and review levels, TL;DRs, fences, triage, completion
// model reviews, drafting, Jev, the gate router, plugins —, its filters, its search over prompts and answers, and its pages.
// The UI, the API (`GET /api/agent-calls`) and the CLI (`hopper audit calls`) read the same records with the same filters.
// Pure.
import { AGENT_CALL_CLASSES, AGENT_CALL_OUTCOMES, type AgentCallClass, type AgentCallDialogue, type AgentCallOutcome, type AgentCallRecord } from './agent-calls.ts';

/** The filters of the audit, each optional; given together, a record must match each. */
export interface AgentCallAuditFilter {
  /** The caller's subsystem: `questions` matches `questions` and each `questions:<level>`. */
  caller?: string;
  /** The callee: its harness, provider, the model asked for or the model that served it. */
  callee?: string;
  class?: AgentCallClass; project?: string; repo?: string; jobId?: string; issue?: string; outcome?: AgentCallOutcome;
  /** The time range of the call's start: from `since`, before `until` (ISO times). */
  since?: string; until?: string;
  /** Words that each must be in the call's prompt, answers or error (case ignored). */
  q?: string;
}

/** A query of the audit: its filters, the page after `cursor` (the `next` of the page before), at most `limit` records. */
export interface AgentCallAuditQuery extends AgentCallAuditFilter { cursor?: string; limit?: number }

/** A page of the audit, newest first. `next`: the cursor of the next, older page, when there may be one. */
export interface AgentCallAuditPage { calls: AgentCallRecord[]; next?: string }

/** One record opened: the record, and its dialogue as turns when it has one. */
export interface AgentCallAuditRecord { call: AgentCallRecord; dialogue?: AgentCallDialogue }

/** A page's records unless the query says. */
export const AGENT_CALL_AUDIT_PAGE = 50;
/** The most records one page answers. */
export const AGENT_CALL_AUDIT_PAGE_MAX = 200;
/** At most this many words of a search. */
export const AGENT_CALL_SEARCH_WORDS = 8;
/** At most this many characters of a record's searchable text. */
export const AGENT_CALL_SEARCH_TEXT_MAX = 200_000;

/** The cursor of the page after `r`: its start and id. */
export const auditCursorOf = (r: Pick<AgentCallRecord, 'startedAt' | 'id'>): string => `${r.startedAt}|${r.id}`;

/** A cursor read back; undefined when it is not one. */
export function auditCursor(cursor: string): { startedAt: string; id: string } | undefined {
  const text = cursor, bar = text.indexOf('|');
  if (bar < 1 || bar === text.length - 1 || Number.isNaN(Date.parse(text.slice(0, bar)))) return undefined;
  return { startedAt: text.slice(0, bar), id: text.slice(bar + 1) };
}

/** The words of a search, lower case, each once; at most `AGENT_CALL_SEARCH_WORDS`. */
export function searchWords(q: string | undefined): string[] {
  const words = (q ?? '').toLowerCase().split(/\s+/).filter((w) => w.length > 0).map((w) => w.slice(0, 100));
  return [...new Set(words)].slice(0, AGENT_CALL_SEARCH_WORDS);
}

/**
 * The text a search reads of a call, lower case: each turn's prompt, the agent's text and reasoning, each tool call's title,
 * input and result, each plan item, each subagent's prompt and result, and the call's error. At most `AGENT_CALL_SEARCH_TEXT_MAX` characters.
 */
export function agentCallSearchText(d: AgentCallDialogue | undefined, error?: string): string {
  const out: string[] = [];
  for (const t of d?.turns ?? []) {
    if (t.prompt) out.push(t.prompt);
    for (const p of t.parts) {
      if (p.kind === 'text' || p.kind === 'reasoning') out.push(p.text);
      else if (p.kind === 'tool') out.push(p.title, p.input, p.result ?? '');
      else if (p.kind === 'plan') out.push(...p.items.map((i) => i.text));
      else out.push(p.title, p.prompt, p.result ?? '');
    }
  }
  if (error) out.push(error);
  return out.filter((s) => s.length > 0).join('\n').toLowerCase().slice(0, AGENT_CALL_SEARCH_TEXT_MAX);
}

/** The filters a query string names (the API's and the CLI's): an unknown class or outcome, or a time that is no time, is said. */
export function auditFilterProblem(f: AgentCallAuditQuery): string | undefined {
  if (f.class !== undefined && !(AGENT_CALL_CLASSES as readonly string[]).includes(f.class)) return `class is one of ${AGENT_CALL_CLASSES.join(', ')}`;
  if (f.outcome !== undefined && !(AGENT_CALL_OUTCOMES as readonly string[]).includes(f.outcome)) return `outcome is one of ${AGENT_CALL_OUTCOMES.join(', ')}`;
  for (const k of ['since', 'until'] as const) if (f[k] !== undefined && Number.isNaN(Date.parse(f[k]))) return `${k} is an ISO time`;
  if (f.cursor !== undefined && !auditCursor(f.cursor)) return 'cursor is the next of a page';
  return undefined;
}
