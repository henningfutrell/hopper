// The audit read log (issue #3323, tenant migration 137): one row per read of the agent-call audit, a transcript, a
// transcript archive or the read log itself. Append-only: the repository adds a row and never changes one, and only `prune`
// (the retention sweep) removes one.
import type { AuditRead, AuditReadListQuery, AuditReadRepository } from '../domain/audit-reads.ts';
import { parse, type StoreContext } from './context.ts';
import type { Param, Row } from './db.ts';

export const AUDIT_READ_TABLE = `CREATE TABLE IF NOT EXISTS audit_reads (
    id TEXT PRIMARY KEY, at TEXT NOT NULL, person TEXT NOT NULL, via TEXT NOT NULL, token_id TEXT, grant_id TEXT, label TEXT,
    kind TEXT NOT NULL, record TEXT, job_id TEXT, path TEXT, filters TEXT, count INTEGER
  );
  CREATE INDEX IF NOT EXISTS audit_reads_at ON audit_reads (at, id)`;

const COLUMNS = 'id, at, person, via, token_id, grant_id, label, kind, record, job_id, path, filters, count';
const text = (v: unknown): string | undefined => (v === null || v === undefined ? undefined : String(v));

function readOf(r: Row): AuditRead {
  const tokenId = text(r.token_id), grantId = text(r.grant_id), label = text(r.label), record = text(r.record), jobId = text(r.job_id), path = text(r.path);
  return {
    id: String(r.id), at: String(r.at), kind: String(r.kind) as AuditRead['kind'],
    reader: { person: String(r.person), via: String(r.via) as AuditRead['reader']['via'], ...(tokenId ? { tokenId } : {}), ...(grantId ? { grantId } : {}), ...(label ? { label } : {}) },
    ...(record ? { record } : {}), ...(jobId ? { jobId } : {}), ...(path ? { path } : {}),
    ...(r.filters !== null ? { filters: parse<Record<string, string>>(r.filters) } : {}), ...(r.count !== null ? { count: Number(r.count) } : {}),
  };
}

export function createAuditReadRepository(c: StoreContext): AuditReadRepository {
  return {
    add(r) {
      c.db.run(`INSERT INTO audit_reads (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        r.id, r.at, r.reader.person, r.reader.via, r.reader.tokenId ?? null, r.reader.grantId ?? null, r.reader.label ?? null,
        r.kind, r.record ?? null, r.jobId ?? null, r.path ?? null, r.filters ? JSON.stringify(r.filters) : null, r.count ?? null);
    },
    list(q: AuditReadListQuery) {
      const where: string[] = [], params: Param[] = [];
      if (q.reader !== undefined) { where.push('(lower(person) = lower(?) OR token_id = ? OR grant_id = ?)'); params.push(q.reader, q.reader, q.reader); }
      if (q.record !== undefined) { where.push('record = ?'); params.push(q.record); }
      if (q.jobId !== undefined) { where.push('job_id = ?'); params.push(q.jobId); }
      if (q.kind !== undefined) { where.push('kind = ?'); params.push(q.kind); }
      if (q.since !== undefined) { where.push('at >= ?'); params.push(q.since); }
      if (q.before !== undefined) { where.push('at < ?'); params.push(q.before); }
      if (q.olderThan) { where.push('(at, id) < (?, ?)'); params.push(q.olderThan.at, q.olderThan.id); }
      return c.db.all(`SELECT ${COLUMNS} FROM audit_reads ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC, id DESC LIMIT ?`, ...params, q.limit).map(readOf);
    },
    prune(before) {
      return c.db.run('DELETE FROM audit_reads WHERE at < ?', before).changes;
    },
  };
}
