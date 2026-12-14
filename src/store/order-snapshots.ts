// The room's ordering snapshots (issue #3374 part 2, tenant migration 136, design.md "Ordering snapshots"): one row per
// snapshot, its version the key, the snapshot as JSON. Only the newest KEPT_SNAPSHOTS stay.
import { KEPT_SNAPSHOTS, type OrderSnapshot, type OrderSnapshotRepository } from '../domain/room-order.ts';
import { parse, type StoreContext } from './context.ts';
import type { Row } from './db.ts';

export const ORDER_SNAPSHOT_TABLE = 'CREATE TABLE IF NOT EXISTS order_snapshots (version INTEGER PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL)';

export function createOrderSnapshotRepository(c: StoreContext): OrderSnapshotRepository {
  const read = (rows: Row[]): OrderSnapshot[] => rows.map((r) => parse<OrderSnapshot>(r.body));
  return {
    add(s) {
      const added = c.db.run('INSERT INTO order_snapshots (version, at, body) VALUES (?, ?, ?) ON CONFLICT (version) DO NOTHING', s.version, s.at, JSON.stringify(s)).changes > 0;
      if (added && s.version > KEPT_SNAPSHOTS) c.db.run('DELETE FROM order_snapshots WHERE version <= ?', s.version - KEPT_SNAPSHOTS);
      return added;
    },
    latest: () => read(c.db.all('SELECT body FROM order_snapshots ORDER BY version DESC LIMIT 1'))[0],
    get: (version) => read(c.db.all('SELECT body FROM order_snapshots WHERE version = ?', version))[0],
    list({ limit = 50, before } = {}) {
      return read(before === undefined
        ? c.db.all('SELECT body FROM order_snapshots ORDER BY version DESC LIMIT ?', limit)
        : c.db.all('SELECT body FROM order_snapshots WHERE version < ? ORDER BY version DESC LIMIT ?', before, limit));
    },
  };
}
