// The watcher trail (issue #3026, tenant migration 115, design.md "The waiting room watcher"): one row per act of the waiting
// room watcher, the act as JSON, with the columns it is read by. `job_ids`: every job the act names, space-separated.
import type { WatcherAct, WatcherActRepository } from '../domain/room-watcher.ts';
import { parse, type StoreContext } from './context.ts';

export const WATCHER_ACT_TABLE = `CREATE TABLE IF NOT EXISTS watcher_acts (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, at TEXT NOT NULL, job_ids TEXT NOT NULL, body TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS watcher_acts_at ON watcher_acts (at)`;

const jobIdsOf = (a: WatcherAct): string => ` ${[...(a.jobId ? [a.jobId] : []), ...(a.jobIds ?? [])].join(' ')} `;

export function createWatcherActRepository(c: StoreContext): WatcherActRepository {
  return {
    keep(a) {
      c.db.run(`INSERT INTO watcher_acts (id, run_id, at, job_ids, body) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET body = excluded.body`, a.id, a.runId, a.at, jobIdsOf(a), JSON.stringify(a));
    },
    get(id) {
      const r = c.db.get('SELECT body FROM watcher_acts WHERE id = ?', id);
      return r ? parse<WatcherAct>(r.body) : undefined;
    },
    list({ jobId, limit = 100 } = {}) {
      const rows = jobId === undefined
        ? c.db.all('SELECT body FROM watcher_acts ORDER BY at DESC, id DESC LIMIT ?', limit)
        : c.db.all('SELECT body FROM watcher_acts WHERE strpos(job_ids, ?) > 0 ORDER BY at DESC, id DESC LIMIT ?', ` ${jobId} `, limit);
      return rows.map((r) => parse<WatcherAct>(r.body));
    },
  };
}
