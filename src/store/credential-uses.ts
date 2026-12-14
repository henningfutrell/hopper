// The key history (issue #3407, instance migration 53): one row per request made with an API token, and per step of an API
// token's or a grant's life, in the instance schema beside the sessions and grants it names; and one row per credential with
// its last use. Append-only: the repository adds an entry and never changes one, and only `prune` (the retention sweep)
// removes one. Never a token or a full hash: a credential is named by its id as it is listed and revoked.
import type { CredentialLastUse, CredentialUse, CredentialUseListQuery, CredentialUseRepository } from '../domain/credential-uses.ts';
import type { StoreContext } from './context.ts';
import type { Param, Row } from './db.ts';

export const CREDENTIAL_USE_TABLES = `CREATE TABLE IF NOT EXISTS credential_uses (
    id TEXT PRIMARY KEY, at TEXT NOT NULL, user_id TEXT NOT NULL, token_id TEXT, grant_id TEXT, label TEXT, kind TEXT NOT NULL,
    method TEXT, route TEXT, path TEXT, action TEXT, target TEXT, status INTEGER, outcome TEXT NOT NULL, reason TEXT, origin TEXT
  );
  CREATE INDEX IF NOT EXISTS credential_uses_token ON credential_uses (token_id, at);
  CREATE INDEX IF NOT EXISTS credential_uses_grant ON credential_uses (grant_id, at);
  CREATE INDEX IF NOT EXISTS credential_uses_at ON credential_uses (at);
  CREATE TABLE IF NOT EXISTS credential_last_uses (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, at TEXT NOT NULL, origin TEXT);`;

const COLUMNS = 'id, at, user_id, token_id, grant_id, label, kind, method, route, path, action, target, status, outcome, reason, origin';
const RETENTION_KEY = 'credentialUseRetentionDays';
const text = (v: unknown): string | undefined => (v === null || v === undefined ? undefined : String(v));

function useOf(r: Row): CredentialUse {
  const tokenId = text(r.token_id), grantId = text(r.grant_id), label = text(r.label);
  const opt = (k: string, v: unknown) => (v === null || v === undefined ? {} : { [k]: k === 'status' ? Number(v) : String(v) });
  return {
    id: String(r.id), at: String(r.at), userId: String(r.user_id),
    credential: { ...(tokenId ? { tokenId } : {}), ...(grantId ? { grantId } : {}), ...(label ? { label } : {}) },
    kind: String(r.kind) as CredentialUse['kind'], outcome: String(r.outcome) as CredentialUse['outcome'],
    ...opt('method', r.method), ...opt('route', r.route), ...opt('path', r.path), ...opt('action', r.action), ...opt('target', r.target),
    ...opt('status', r.status), ...opt('reason', r.reason), ...opt('from', r.origin),
  };
}

export function createCredentialUseRepository(c: StoreContext): CredentialUseRepository {
  return {
    add(u) {
      c.tx(() => {
        c.db.run(`INSERT INTO credential_uses (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          u.id, u.at, u.userId, u.credential.tokenId ?? null, u.credential.grantId ?? null, u.credential.label ?? null, u.kind,
          u.method ?? null, u.route ?? null, u.path ?? null, u.action ?? null, u.target ?? null, u.status ?? null, u.outcome, u.reason ?? null, u.from ?? null);
        if (u.kind !== 'request') return;
        for (const id of [u.credential.tokenId, u.credential.grantId]) {
          if (id === undefined) continue;
          c.db.run(`INSERT INTO credential_last_uses (id, user_id, at, origin) VALUES (?, ?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET at = excluded.at, origin = excluded.origin WHERE credential_last_uses.at <= excluded.at`, id, u.userId, u.at, u.from ?? null);
        }
      });
    },
    list(q: CredentialUseListQuery) {
      const where = ['user_id = ?', '(token_id = ? OR grant_id = ?)'], params: Param[] = [q.userId, q.id, q.id];
      if (q.route !== undefined) { where.push('(route = ? OR action = ? OR path LIKE ?)'); params.push(q.route, q.route, `${q.route.replace(/[\\%_]/g, '\\$&')}%`); }
      if (q.result === 'lifecycle') where.push("kind = 'lifecycle'");
      else if (q.result !== undefined) { where.push("kind = 'request' AND outcome = ?"); params.push(q.result); }
      if (q.since !== undefined) { where.push('at >= ?'); params.push(q.since); }
      if (q.before !== undefined) { where.push('at < ?'); params.push(q.before); }
      if (q.olderThan) { where.push('(at, id) < (?, ?)'); params.push(q.olderThan.at, q.olderThan.id); }
      return c.db.all(`SELECT ${COLUMNS} FROM credential_uses WHERE ${where.join(' AND ')} ORDER BY at DESC, id DESC LIMIT ?`, ...params, q.limit).map(useOf);
    },
    lastUses(userId) {
      const out = new Map<string, CredentialLastUse>();
      for (const r of c.db.all('SELECT id, at, origin FROM credential_last_uses WHERE user_id = ?', userId)) {
        const from = text(r.origin);
        out.set(String(r.id), { at: String(r.at), ...(from ? { from } : {}) });
      }
      return out;
    },
    ownerOf(tokenId) {
      const r = c.db.get('SELECT user_id FROM credential_uses WHERE token_id = ? ORDER BY at DESC LIMIT 1', tokenId);
      return r ? String(r.user_id) : undefined;
    },
    prune(before) {
      return c.tx(() => {
        c.db.run('DELETE FROM credential_last_uses WHERE at < ?', before);
        return c.db.run('DELETE FROM credential_uses WHERE at < ?', before).changes;
      });
    },
    retentionDays() {
      const r = c.db.get('SELECT value FROM settings WHERE key = ?', RETENTION_KEY);
      return r ? Number(r.value) : undefined;
    },
    setRetentionDays(days) {
      c.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', RETENTION_KEY, String(days));
    },
  };
}
