// The UI graph (issue #3232, tenant migration 124, design.md "UI audit loop"): the UI audit loop's states and transitions of
// each target, the record as JSON with the columns it is read by, so the next audit slice resumes the frontier after a
// restart of the hopper or of its box. One transition per target, from-state and action: the newest replaces it.
// Part 5: each target's deploy mark (tenant migration 125).
import type { UiGraphRepository, UiState, UiTransition } from '../domain/ui-audit-graph.ts';
import { parse, type StoreContext } from './context.ts';

export const UI_GRAPH_TABLES = `CREATE TABLE IF NOT EXISTS ui_graph_states (target TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (target, id));
  CREATE TABLE IF NOT EXISTS ui_graph_transitions (target TEXT NOT NULL, from_id TEXT NOT NULL, action TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (target, from_id, action))`;
// Tenant migration 125 (issue #3232 part 5): each target's deploy mark, the fingerprint of its last deploy. A table only: the
// build before runs on it, and never reads it.
export const UI_GRAPH_DEPLOYS_TABLE = `CREATE TABLE IF NOT EXISTS ui_graph_deploys (target TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, seen_at TEXT NOT NULL)`;

const actionKey = (t: UiTransition): string => `${t.action.verb} ${t.action.selector}`;

export function createUiGraphRepository(c: StoreContext): UiGraphRepository {
  return {
    putStates(states) {
      c.tx(() => {
        for (const s of states) {
          c.db.run(`INSERT INTO ui_graph_states (target, id, body) VALUES (?, ?, ?)
            ON CONFLICT (target, id) DO UPDATE SET body = excluded.body`, s.target, s.id, JSON.stringify(s));
        }
      });
    },
    putTransition(t) {
      c.db.run(`INSERT INTO ui_graph_transitions (target, from_id, action, body) VALUES (?, ?, ?, ?)
        ON CONFLICT (target, from_id, action) DO UPDATE SET body = excluded.body`, t.target, t.from, actionKey(t), JSON.stringify(t));
    },
    states: (target) => c.db.all('SELECT body FROM ui_graph_states WHERE target = ? ORDER BY id', target).map((r) => parse<UiState>(r.body)),
    transitions: (target) => c.db.all('SELECT body FROM ui_graph_transitions WHERE target = ? ORDER BY from_id, action', target).map((r) => parse<UiTransition>(r.body)),
    targets: () => c.db.all('SELECT DISTINCT target FROM ui_graph_states ORDER BY target').map((r) => String(r.target)),
    drop(target) {
      c.tx(() => {
        c.db.run('DELETE FROM ui_graph_states WHERE target = ?', target);
        c.db.run('DELETE FROM ui_graph_transitions WHERE target = ?', target);
        c.db.run('DELETE FROM ui_graph_deploys WHERE target = ?', target);
      });
    },
    deploy(target) {
      const r = c.db.get('SELECT fingerprint, seen_at FROM ui_graph_deploys WHERE target = ?', target);
      return r ? { fingerprint: String(r.fingerprint), seenAt: String(r.seen_at) } : undefined;
    },
    putDeploy(target, fingerprint, at) {
      c.db.run(`INSERT INTO ui_graph_deploys (target, fingerprint, seen_at) VALUES (?, ?, ?)
        ON CONFLICT (target) DO UPDATE SET fingerprint = excluded.fingerprint, seen_at = excluded.seen_at`, target, fingerprint, at);
    },
  };
}
