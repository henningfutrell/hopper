// The Signals (issue #3164, tenant migration 121, design.md "Signals"): one row per Signal, the record as JSON, with the
// columns it is read by. `key`: its dedupe key, unique, so a delivery recorded again is a no-op on any host. `links`: each
// entity link as ` kind:ref `, space-separated, for a read by link.
import type { IntakeSignal, SignalLink, SignalRepository } from '../domain/signals.ts';
import { parse, type StoreContext } from './context.ts';

export const SIGNAL_TABLE = `CREATE TABLE IF NOT EXISTS signals (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, received_at TEXT NOT NULL, links TEXT NOT NULL, body TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS signals_received_at ON signals (received_at)`;

const linkText = (l: SignalLink): string => `${l.kind}:${l.ref.replace(/\s+/g, '')}`;
const linksOf = (s: IntakeSignal): string => ` ${s.links.map(linkText).join(' ')} `;

export function createSignalRepository(c: StoreContext): SignalRepository {
  const byKey = (key: string): IntakeSignal | undefined => {
    const r = c.db.get('SELECT body FROM signals WHERE key = ?', key);
    return r ? parse<IntakeSignal>(r.body) : undefined;
  };
  return {
    record(draft, id, at) {
      const signal: IntakeSignal = { id, ...draft, receivedAt: at, jobIds: [] };
      return c.tx(() => {
        c.db.run('INSERT INTO signals (id, key, received_at, links, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING',
          id, draft.key, at, linksOf(signal), JSON.stringify(signal));
        const kept = byKey(draft.key)!;
        return { signal: kept, replayed: kept.id !== id };
      });
    },
    linkJob(key, jobId) {
      const s = byKey(key);
      if (!s || s.jobIds.includes(jobId)) return;
      c.db.run('UPDATE signals SET body = ? WHERE key = ?', JSON.stringify({ ...s, jobIds: [...s.jobIds, jobId] }), key);
    },
    byKey,
    // One signal source's Signals (part 3): its keys start with its kind and name.
    withPrefix(prefix, limit = 500) {
      return c.db.all('SELECT body FROM signals WHERE starts_with(key, ?) ORDER BY received_at, id LIMIT ?', prefix, limit).map((r) => parse<IntakeSignal>(r.body));
    },
    setTrust(key, trust) {
      const s = byKey(key);
      if (s && s.trust !== trust) c.db.run('UPDATE signals SET body = ? WHERE key = ?', JSON.stringify({ ...s, trust }), key);
    },
    list({ link, kind, limit = 100 } = {}) {
      const rows = link === undefined && kind === undefined
        ? c.db.all('SELECT body FROM signals ORDER BY received_at DESC, id DESC LIMIT ?', limit)
        : link === undefined ? c.db.all('SELECT body FROM signals WHERE strpos(links, ?) > 0 ORDER BY received_at DESC, id DESC LIMIT ?', ` ${kind}:`, limit)
        : c.db.all('SELECT body FROM signals WHERE strpos(links, ?) > 0 ORDER BY received_at DESC, id DESC LIMIT ?', ` ${linkText(link)} `, limit);
      return rows.map((r) => parse<IntakeSignal>(r.body));
    },
  };
}
