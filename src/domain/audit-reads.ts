// The audit read log (issue #3323, design.md "The audit read log"): each read of the agent-call audit — one record, a list
// or a search with its filters, a job's transcript, a transcript archive read or downloaded — and each read of the read log
// itself is one entry: who read (the person, and the API token and its grant, or the operator CLI), when, which way (`ui`,
// `api`, `cli`), and what. Append-only: only the retention sweep removes an entry. A read of the read log adds one entry,
// and that entry is not read again as a new read: no loop. Pure.
import type { ActionVia } from './failures.ts';

/**
 * What was read: `call`, one agent-call record; `calls`, a list or a search of them; `transcript`, a job's transcript;
 * `archive`, a job's transcript archive's manifest; `archive-entry`, one entry of it; `archive-download`, a job's archive
 * downloaded; `daily-archive-download`, a day's archive downloaded; `reads`, the read log itself.
 */
export const AUDIT_READ_KINDS = ['call', 'calls', 'transcript', 'archive', 'archive-entry', 'archive-download', 'daily-archive-download', 'reads'] as const;
export type AuditReadKind = typeof AUDIT_READ_KINDS[number];

/** Who read: the person, and the way. Through an API token, its id, its grant's and its label. */
export interface AuditReader { person: string; via: ActionVia; tokenId?: string; grantId?: string; label?: string }

/** What was read: its kind; the record (a call's id, a job's id, a day); an archive entry's path; the filters of a list; how many records a list answered. */
export interface AuditReadWhat { kind: AuditReadKind; record?: string; jobId?: string; path?: string; filters?: Record<string, string>; count?: number }

/** One entry of the read log. */
export interface AuditRead extends AuditReadWhat { id: string; at: string; reader: AuditReader }

/** A query of the read log: each filter optional; given together, an entry must match each. */
export interface AuditReadFilter {
  /** The reader: their name (case ignored), an API token's id or its grant's. */
  reader?: string;
  /** The record read: a call's id, a job's id or a day. */
  record?: string;
  jobId?: string; kind?: AuditReadKind;
  /** The time range of the read: from `since`, before `until` (ISO times). */
  since?: string; until?: string;
}
export interface AuditReadQuery extends AuditReadFilter { cursor?: string; limit?: number }
export interface AuditReadPage { reads: AuditRead[]; next?: string }

/** The store's query: the filters, the entries older than a cursor, at most `limit`. */
export interface AuditReadListQuery extends Omit<AuditReadFilter, 'until'> { before?: string; olderThan?: { at: string; id: string }; limit: number }

export interface AuditReadRepository {
  /** Keeps a new entry. The only write: an entry is never changed. */
  add(r: AuditRead): void;
  /** The entries the query keeps, newest first. */
  list(q: AuditReadListQuery): AuditRead[];
  /** Removes each entry read before `before`: the retention sweep, the only removal. Answers how many. */
  prune(before: string): number;
}

export const AUDIT_READ_PAGE = 50;
export const AUDIT_READ_PAGE_MAX = 200;
/** How many days an entry is kept unless an admin says (Settings → Agent calls). */
export const DEFAULT_READ_LOG_RETENTION_DAYS = 365;

/** The cursor of the page after `r`: its time and id. */
export const auditReadCursorOf = (r: Pick<AuditRead, 'at' | 'id'>): string => `${r.at}|${r.id}`;

/** A cursor read back; undefined when it is not one. */
export function auditReadCursor(cursor: string): { at: string; id: string } | undefined {
  const bar = cursor.indexOf('|');
  if (bar < 1 || bar === cursor.length - 1 || Number.isNaN(Date.parse(cursor.slice(0, bar)))) return undefined;
  return { at: cursor.slice(0, bar), id: cursor.slice(bar + 1) };
}

/** Why the query cannot be read: an unknown kind, a time that is no time, a cursor that is none. */
export function auditReadFilterProblem(q: AuditReadQuery): string | undefined {
  if (q.kind !== undefined && !(AUDIT_READ_KINDS as readonly string[]).includes(q.kind)) return `kind is one of ${AUDIT_READ_KINDS.join(', ')}`;
  for (const k of ['since', 'until'] as const) if (q[k] !== undefined && Number.isNaN(Date.parse(q[k]))) return `${k} is an ISO time`;
  if (q.cursor !== undefined && !auditReadCursor(q.cursor)) return 'cursor is the next of a page';
  return undefined;
}

/** The time before which an entry is past the retention. */
export const readLogRetentionCut = (days: number, now: Date): string => new Date(now.getTime() - days * 86_400_000).toISOString();

/** The filters as kept on a list's entry: each given one as text, none empty. */
export function filtersOf(q: object): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') out[k] = String(v);
  return Object.keys(out).length ? out : undefined;
}
