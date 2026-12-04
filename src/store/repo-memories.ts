// The memory entries of each repository (issue #2847, tenant migration 104, design.md "Repository memory"): one row each,
// its fields as JSON, with the columns read by — its repository and when it changed last. An entry kept before the trust
// tier (issue #3174) is read with the tier `memoryTrustOf` gives it: no migration, and the build before reads the new field
// as none. The column `repo` holds the key of the entry's memory store (issue #3174 part 6): a repository's `owner/name`,
// as before, else `org:<owner>`, `global`, `conductor:<id>` or `private:<name>`.
import { memoryScopeOf, memoryStoreOf } from '../domain/memory-stores.ts';
import { memoryTrustOf, type MemoryEntry, type MemoryEntryRepository } from '../domain/repo-memory.ts';
import { parse, type StoreContext } from './context.ts';

export const MEMORY_ENTRY_TABLE = `CREATE TABLE IF NOT EXISTS memory_entries (id TEXT PRIMARY KEY, repo TEXT NOT NULL, updated_at TEXT NOT NULL, body TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS memory_entries_repo ON memory_entries (repo, updated_at)`;

// A conductor's entry kept before this part (issue #3177 part 6) holds its store in `repo`: it is read in `store`, no migration.
const entryOf = (body: unknown): MemoryEntry => {
  const e = parse<MemoryEntry>(body);
  const { repo, ...rest } = e;
  const placed = repo !== undefined && memoryScopeOf(repo) !== 'repo' ? { ...rest, store: e.store ?? repo } : e;
  return { ...placed, trust: memoryTrustOf(e) };
};

export function createMemoryEntryRepository(c: StoreContext): MemoryEntryRepository {
  const many = (sql: string, ...args: string[]): MemoryEntry[] => c.db.all(sql, ...args).map((r) => entryOf(r.body));
  return {
    list: (store) => (store === undefined
      ? many('SELECT body FROM memory_entries ORDER BY updated_at DESC, id')
      : many('SELECT body FROM memory_entries WHERE repo = ? ORDER BY updated_at DESC, id', store)),
    get(id) {
      const r = c.db.get('SELECT body FROM memory_entries WHERE id = ?', id);
      return r ? entryOf(r.body) : undefined;
    },
    put(e) {
      c.db.run(`INSERT INTO memory_entries (id, repo, updated_at, body) VALUES (?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET repo = excluded.repo, updated_at = excluded.updated_at, body = excluded.body`, e.id, memoryStoreOf(e), e.updatedAt, JSON.stringify(e));
    },
    remove: (id) => c.db.run('DELETE FROM memory_entries WHERE id = ?', id).changes > 0,
  };
}
