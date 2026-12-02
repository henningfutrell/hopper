// The usage alerts (issue #3023, tenant migration 112, design.md "Usage alerts"): one row per raised alert, its fields as
// JSON, with the columns read by. One open alert per key: a unique index over the open rows. Numbers only, never prompt text.
import type { UsageAlert, UsageAlertRepository } from '../domain/usage-alerts.ts';
import { parse, type StoreContext } from './context.ts';

export const USAGE_ALERT_TABLE = `CREATE TABLE IF NOT EXISTS usage_alerts (id TEXT PRIMARY KEY, rule TEXT NOT NULL, key TEXT NOT NULL, base TEXT NOT NULL,
    job_id TEXT, raised_at TEXT NOT NULL, cleared_at TEXT, snoozed_until TEXT, body TEXT NOT NULL);
  CREATE UNIQUE INDEX IF NOT EXISTS usage_alerts_open_key ON usage_alerts (key) WHERE cleared_at IS NULL;
  CREATE INDEX IF NOT EXISTS usage_alerts_raised ON usage_alerts (raised_at);
  CREATE INDEX IF NOT EXISTS usage_alerts_cleared_key ON usage_alerts (key, cleared_at)`;

export function createUsageAlertRepository(c: StoreContext): UsageAlertRepository {
  const many = (sql: string, ...args: (string | number)[]): UsageAlert[] => c.db.all(sql, ...args).map((r) => parse<UsageAlert>(r.body));
  const get = (id: string): UsageAlert | undefined => { const r = c.db.get('SELECT body FROM usage_alerts WHERE id = ?', id); return r ? parse<UsageAlert>(r.body) : undefined; };
  const write = (a: UsageAlert): void => {
    c.db.run('UPDATE usage_alerts SET cleared_at = ?, snoozed_until = ?, body = ? WHERE id = ?', a.clearedAt ?? null, a.snoozedUntil ?? null, JSON.stringify(a), a.id);
  };
  return {
    raise(facts, id, at) {
      const a: UsageAlert = { id, ...facts, raisedAt: at };
      const done = c.db.run(`INSERT INTO usage_alerts (id, rule, key, base, job_id, raised_at, body) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (key) WHERE cleared_at IS NULL DO NOTHING`, id, a.rule, a.key, a.base, a.jobId ?? null, at, JSON.stringify(a));
      return done.changes > 0 ? a : undefined;
    },
    clear(id, at, why) {
      const a = get(id);
      if (!a || a.clearedAt) return undefined;
      const cleared: UsageAlert = { ...a, clearedAt: at, cleared: why };
      write(cleared);
      return cleared;
    },
    get,
    open(bases) {
      if (bases === undefined) return many('SELECT body FROM usage_alerts WHERE cleared_at IS NULL ORDER BY raised_at, id');
      if (bases.length === 0) return [];
      return many(`SELECT body FROM usage_alerts WHERE cleared_at IS NULL AND base IN (${bases.map(() => '?').join(', ')}) ORDER BY raised_at, id`, ...bases);
    },
    list({ state, now, rule, jobId, limit = 200 }) {
      const where: string[] = [], args: (string | number)[] = [];
      if (state === 'open') { where.push('cleared_at IS NULL AND (snoozed_until IS NULL OR snoozed_until <= ?)'); args.push(now); }
      if (state === 'snoozed') { where.push('cleared_at IS NULL AND snoozed_until > ?'); args.push(now); }
      if (rule !== undefined) { where.push('rule = ?'); args.push(rule); }
      if (jobId !== undefined) { where.push('job_id = ?'); args.push(jobId); }
      args.push(limit);
      return many(`SELECT body FROM usage_alerts ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY raised_at DESC, id DESC LIMIT ?`, ...args);
    },
    lastClearedAt(key) {
      const r = c.db.get('SELECT MAX(cleared_at) AS at FROM usage_alerts WHERE key = ? AND cleared_at IS NOT NULL', key);
      return typeof r?.at === 'string' ? r.at : undefined;
    },
    raisedSince(rule, since) {
      return Number(c.db.get('SELECT COUNT(*) AS n FROM usage_alerts WHERE rule = ? AND raised_at >= ?', rule, since)?.n ?? 0);
    },
    update(id, patch) {
      const a = get(id);
      if (!a) return undefined;
      const next: UsageAlert = { ...a, ...patch };
      write(next);
      return next;
    },
  };
}
