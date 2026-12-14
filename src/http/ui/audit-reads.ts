// The audit read log (issue #3323, design.md "The audit read log"): each read of the agent-call audit, of a job's transcript
// or a transcript archive, and of the read log itself, recorded as one entry and one `audit.read` event, as `terminal.opened`
// records a read of a pane: who (the person, the API token and its grant, or the operator CLI), when, which way and what.
// `GET /api/audit-reads` lists the entries, with filters by reader, record, job, kind and time; that read is one entry too,
// and no more: the entry is made after the list, and is never read as a new read. Admin. Append-only: no route changes or
// removes an entry; only the retention sweep (Settings → Agent calls) does.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AUDIT_READ_KINDS, AUDIT_READ_PAGE, AUDIT_READ_PAGE_MAX, auditReadCursor, auditReadCursorOf, auditReadFilterProblem, filtersOf,
  type AuditRead, type AuditReader, type AuditReadPage, type AuditReadQuery, type AuditReadWhat,
} from '../../domain/audit-reads.ts';
import type { Clock } from '../../domain/ports.ts';
import { roleAllows } from '../../domain/types.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { actingOf } from './sessions.ts';

/** Who reads through the request: the person and the way; through an API token, its id, its grant's and its label. */
export function auditReaderOf(req: FastifyRequest): AuditReader {
  const s = signedInOf(req);
  if (!s) throw new HttpError(401, 'sign in to read the audit');
  return {
    ...actingOf(s), ...(s.tokenId !== undefined ? { tokenId: s.tokenId } : {}), ...(s.grantId !== undefined ? { grantId: s.grantId } : {}),
    ...(s.label !== undefined ? { label: s.label } : {}),
  };
}

/** The read kept: one entry of the read log and its `audit.read` event, together. Answers the entry. */
export function recordAuditRead(req: FastifyRequest, store: Pick<TenantParts['store'], 'auditReads' | 'events' | 'tx'>, clock: Clock, what: AuditReadWhat): AuditRead {
  const reader = auditReaderOf(req);
  const read: AuditRead = { id: randomUUID(), at: clock.now().toISOString(), reader, ...what };
  const { kind, record, jobId, path, filters, count } = read;
  store.tx(() => {
    store.auditReads.add(read);
    store.events.append({
      type: 'audit.read', ...(jobId ? { jobId } : {}),
      data: { readId: read.id, kind, ...reader, ...(record ? { record } : {}), ...(path ? { path } : {}), ...(filters ? { filters } : {}), ...(count !== undefined ? { count } : {}) },
    });
  });
  return read;
}

const text = (what: string) => z.string().min(1).max(300).optional().describe(what);
export const auditReadsQuery = z.strictObject({
  reader: text('the reader: their name (case ignored), an API token\'s id or its grant\'s'),
  record: text('the record read: an agent call\'s id, a job\'s id or a day'),
  job: text('the job id'),
  kind: z.enum(AUDIT_READ_KINDS).optional().describe(`one of ${AUDIT_READ_KINDS.join(', ')}`),
  since: text('the reads at this ISO time or after'),
  until: text('the reads before this ISO time'),
  cursor: text('the `next` of the page before'),
  limit: z.coerce.number().int().min(1).max(AUDIT_READ_PAGE_MAX).optional().describe(`how many entries at most (default ${AUDIT_READ_PAGE})`),
});

export const AUDIT_READ_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/audit-reads', tag: 'Jobs', summary: 'List the audit read log', description: `Issue #3323: each read of the agent-call audit (a record, a list or a search with its filters), a job's transcript or a transcript archive (its manifest, an entry, a download), and of this read log, newest first: \`at\`, \`reader\` (\`person\`, \`via\` \`ui\`, \`api\` or \`cli\`, and through an API token its \`tokenId\`, \`grantId\` and \`label\`), \`kind\`, \`record\`, \`jobId\`, \`path\`, \`filters\` and \`count\`. The filters combine: \`reader\`, \`record\`, \`job\`, \`kind\` and the time range \`since\`/\`until\`. \`next\` is the \`cursor\` of the next, older page. Admin. This read is recorded too, once (\`audit.read\`, kind \`reads\`), after the list: it is not in its own answer. No route changes or removes an entry; only the retention sweep does (\`readLogRetentionDays\`).`, role: 'admin', query: auditReadsQuery, returns: '`AuditReadPage` `{ reads, next? }`', errors: [400, 403] },
];

export function registerAuditReadRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => TenantParts; clock: Clock }): void {
  app.get('/api/audit-reads', async (req): Promise<AuditReadPage> => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to read the audit read log');
    if (!roleAllows(s.role, 'admin')) throw new HttpError(403, 'reading the audit read log needs the admin role');
    const given = parseWith(auditReadsQuery, req.query ?? {});
    const { job, ...rest } = given;
    const q: AuditReadQuery = { ...rest, ...(job ? { jobId: job } : {}) };
    const problem = auditReadFilterProblem(q);
    if (problem) throw new HttpError(400, problem);
    const { store } = o.tenant(req);
    const limit = q.limit ?? AUDIT_READ_PAGE, older = q.cursor ? auditReadCursor(q.cursor) : undefined;
    const reads = store.auditReads.list({
      ...(q.reader ? { reader: q.reader } : {}), ...(q.record ? { record: q.record } : {}), ...(q.jobId ? { jobId: q.jobId } : {}),
      ...(q.kind ? { kind: q.kind } : {}), ...(q.since ? { since: q.since } : {}), ...(q.until ? { before: q.until } : {}),
      ...(older ? { olderThan: older } : {}), limit: limit + 1,
    });
    const page = reads.slice(0, limit), last = page[page.length - 1];
    // The read of the read log: one entry, after the list, so it is not in its own answer and is never read again as a read.
    const filters = filtersOf(given);
    recordAuditRead(req, store, o.clock, { kind: 'reads', ...(job ? { jobId: job } : {}), ...(filters ? { filters } : {}), count: page.length });
    return { reads: page, ...(reads.length > limit && last ? { next: auditReadCursorOf(last) } : {}) };
  });
}
