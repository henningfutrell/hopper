// The saved workflow definitions (issue #3178 part 6, tenant migration 123, design.md "Workflows: pipeline and
// judge-and-verify"): one row per version of a named definition, the saved record as JSON. `seq` orders the saves of the
// user, so the newest version of a name is the one saved last, also within one millisecond.
import { SAVED_MOST_VERSIONS, workflowVersion, type SavedWorkflowDefinition, type WorkflowDefinitionRepository } from '../domain/workflows.ts';
import { parse, type StoreContext } from './context.ts';

export const WORKFLOW_DEFINITION_TABLE = 'CREATE TABLE IF NOT EXISTS workflow_definitions (name TEXT NOT NULL, version TEXT NOT NULL, seq BIGINT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (name, version))';

export function createWorkflowDefinitionRepository(c: StoreContext): WorkflowDefinitionRepository {
  const versions = (name: string): SavedWorkflowDefinition[] =>
    c.db.all('SELECT body FROM workflow_definitions WHERE name = ? ORDER BY seq DESC', name).map((r) => parse<SavedWorkflowDefinition>(r.body));
  return {
    save(d, by) {
      return c.tx(() => {
        const version = workflowVersion(d);
        const seq = Number(c.db.get('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM workflow_definitions')!.n);
        const kept = c.db.get('SELECT body FROM workflow_definitions WHERE name = ? AND version = ?', d.name, version);
        if (kept) {
          // The same version again: it becomes the newest, as it was first saved.
          c.db.run('UPDATE workflow_definitions SET seq = ? WHERE name = ? AND version = ?', seq, d.name, version);
          return { saved: parse<SavedWorkflowDefinition>(kept.body), replayed: true };
        }
        const saved: SavedWorkflowDefinition = { name: d.name, kind: d.kind, version, definition: d, savedAt: c.clock.now().toISOString(), by };
        c.db.run('INSERT INTO workflow_definitions (name, version, seq, body) VALUES (?, ?, ?, ?)', d.name, version, seq, JSON.stringify(saved));
        // The oldest versions past the most kept go: an instance pins its definition whole, so it loses nothing.
        for (const old of versions(d.name).slice(SAVED_MOST_VERSIONS)) c.db.run('DELETE FROM workflow_definitions WHERE name = ? AND version = ?', d.name, old.version);
        return { saved, replayed: false };
      });
    },
    list() {
      const counts = new Map(c.db.all('SELECT name, COUNT(*) AS n FROM workflow_definitions GROUP BY name').map((r) => [r.name as string, Number(r.n)]));
      return c.db.all(`SELECT DISTINCT ON (name) body FROM workflow_definitions ORDER BY name, seq DESC`)
        .map((r) => parse<SavedWorkflowDefinition>(r.body)).map((d) => ({ ...d, versions: counts.get(d.name) ?? 1 }));
    },
    versions,
    get(name, version) {
      const r = version === undefined
        ? c.db.get('SELECT body FROM workflow_definitions WHERE name = ? ORDER BY seq DESC LIMIT 1', name)
        : c.db.get('SELECT body FROM workflow_definitions WHERE name = ? AND version = ?', name, version);
      return r ? parse<SavedWorkflowDefinition>(r.body) : undefined;
    },
    remove(name) {
      const n = versions(name).length;
      c.db.run('DELETE FROM workflow_definitions WHERE name = ?', name);
      return n;
    },
  };
}
