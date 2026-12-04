// The conductors (issue #3177, tenant migration 122, design.md "Conductors"): one row per conductor, the record as JSON, with
// its name, unique, so two conductors never share one.
import type { Conductor, ConductorRepository } from '../domain/conductors.ts';
import { parse, type StoreContext } from './context.ts';

export const CONDUCTOR_TABLE = 'CREATE TABLE IF NOT EXISTS conductors (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, body TEXT NOT NULL)';

export function createConductorRepository(c: StoreContext): ConductorRepository {
  return {
    list: () => c.db.all('SELECT body FROM conductors ORDER BY name').map((r) => parse<Conductor>(r.body)),
    get(id) {
      const r = c.db.get('SELECT body FROM conductors WHERE id = ?', id);
      return r ? parse<Conductor>(r.body) : undefined;
    },
    byName(name) {
      const r = c.db.get('SELECT body FROM conductors WHERE name = ?', name);
      return r ? parse<Conductor>(r.body) : undefined;
    },
    keep(k) {
      c.db.run(`INSERT INTO conductors (id, name, body) VALUES (?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET name = excluded.name, body = excluded.body`, k.id, k.name, JSON.stringify(k));
    },
    remove(id) { c.db.run('DELETE FROM conductors WHERE id = ?', id); },
  };
}
