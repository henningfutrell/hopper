// The transcript archives (issue #3320, tenant migration 129): one row per archive — a job's, or a day's supporting calls
// with no job —, the zip as base64 text (as `job_checkpoints` keeps a session). Apart from the checkpoints: their cleanup
// never reaches it. Only `prune` removes a row.
import type { TranscriptArchive, TranscriptArchiveRepository } from '../domain/transcript-archives.ts';
import type { StoreContext } from './context.ts';
import type { Row } from './db.ts';

export const TRANSCRIPT_ARCHIVE_TABLE = `CREATE TABLE IF NOT EXISTS transcript_archives (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, job_id TEXT, day TEXT, at TEXT NOT NULL, written_at TEXT NOT NULL, ended INTEGER NOT NULL,
    calls_through TEXT, bytes BIGINT NOT NULL, entries INTEGER NOT NULL, zip TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS transcript_archives_at ON transcript_archives (at);
  CREATE INDEX IF NOT EXISTS transcript_archives_open ON transcript_archives (job_id) WHERE ended = 0`;

const COLUMNS = 'id, kind, job_id, day, at, written_at, ended, calls_through, bytes, entries';

function archiveOf(r: Row): TranscriptArchive {
  return {
    id: String(r.id), kind: String(r.kind) as TranscriptArchive['kind'], ...(r.job_id !== null ? { jobId: String(r.job_id) } : {}), ...(r.day !== null ? { day: String(r.day) } : {}),
    at: String(r.at), writtenAt: String(r.written_at), ended: Number(r.ended) === 1, ...(r.calls_through !== null ? { callsThrough: String(r.calls_through) } : {}),
    bytes: Number(r.bytes), entries: Number(r.entries),
  };
}

export function createTranscriptArchiveRepository(c: StoreContext): TranscriptArchiveRepository {
  return {
    put(a, zip) {
      c.db.run(`INSERT INTO transcript_archives (id, kind, job_id, day, at, written_at, ended, calls_through, bytes, entries, zip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET at = excluded.at, written_at = excluded.written_at, ended = excluded.ended, calls_through = excluded.calls_through,
        bytes = excluded.bytes, entries = excluded.entries, zip = excluded.zip`,
      a.id, a.kind, a.jobId ?? null, a.day ?? null, a.at, a.writtenAt, a.ended ? 1 : 0, a.callsThrough ?? null, a.bytes, a.entries, zip.toString('base64'));
    },
    get(id) {
      const r = c.db.get(`SELECT ${COLUMNS} FROM transcript_archives WHERE id = ?`, id);
      return r ? archiveOf(r) : undefined;
    },
    zip(id) {
      const r = c.db.get('SELECT zip FROM transcript_archives WHERE id = ?', id);
      return r ? Buffer.from(String(r.zip), 'base64') : undefined;
    },
    open: () => c.db.all(`SELECT ${COLUMNS} FROM transcript_archives WHERE ended = 0 ORDER BY at`).map(archiveOf),
    ended(jobIds) {
      if (jobIds.length === 0) return new Set();
      const rows = c.db.all(`SELECT job_id FROM transcript_archives WHERE ended = 1 AND job_id IN (${jobIds.map(() => '?').join(', ')})`, ...jobIds);
      return new Set(rows.map((r) => String(r.job_id)));
    },
    days: (limit) => c.db.all(`SELECT ${COLUMNS} FROM transcript_archives WHERE kind = 'daily' ORDER BY day DESC LIMIT ?`, limit).map(archiveOf),
    prune: (before) => c.db.run('DELETE FROM transcript_archives WHERE at < ?', before).changes,
  };
}
