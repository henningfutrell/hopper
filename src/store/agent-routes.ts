// The agent routes (issue #3329, tenant migration 132): one row per caller and tier, its agent and fallback as JSON. Seeded with
// the shipped defaults (`edited_at` null), so an install keeps what each caller ran before the map; an admin's edit sets
// `edited_at` and `edited_by`. The same migration adds `route` to `agent_calls`: which entry picked a call's agent.
import { DEFAULT_AGENT_ROUTES, type AgentRoute, type AgentRouteRepository } from '../domain/agent-routes.ts';
import { parse, type StoreContext } from './context.ts';
import type { Db, Row } from './db.ts';

export const AGENT_ROUTE_TABLE = `CREATE TABLE IF NOT EXISTS agent_routes (
    caller TEXT NOT NULL, tier TEXT NOT NULL, agent TEXT NOT NULL, fallback TEXT, edited_at TEXT, edited_by TEXT, PRIMARY KEY (caller, tier)
  )`;

const SEED = 'INSERT INTO agent_routes (caller, tier, agent, fallback, edited_at, edited_by) VALUES (?, ?, ?, ?, NULL, NULL) ON CONFLICT (caller, tier) DO NOTHING';
const seed = (db: Pick<Db, 'run'>, r: AgentRoute): void => {
  db.run(SEED, r.caller, r.tier, JSON.stringify(r.agent), r.fallback ? JSON.stringify(r.fallback) : null);
};

/**
 * Tenant migration 132: the `agent_routes` table with the shipped defaults, and the `route` column of `agent_calls`. A table
 * and a nullable column: the build before runs on them, and never reads them.
 */
export function agentRoutesMigration(db: Db): void {
  db.exec(AGENT_ROUTE_TABLE);
  db.exec('ALTER TABLE agent_calls ADD COLUMN IF NOT EXISTS route TEXT');
  for (const r of DEFAULT_AGENT_ROUTES) seed(db, r);
}

/**
 * Tenant migrations 133 to 135: the shipped defaults seeded again, for the entries added after 132 (issue #3329 part 2: the
 * question and reviewer levels, `questions:*` and `review:*`; part 3: `room-watcher`, `conductor:*` and `issue-drafts`; part 4:
 * `job`). Rows
 * only, none kept changed: the build before runs on them.
 */
export function seedAgentRoutes(db: Db): void {
  for (const r of DEFAULT_AGENT_ROUTES) seed(db, r);
}

function routeOf(r: Row): AgentRoute {
  return {
    caller: String(r.caller), tier: String(r.tier) as AgentRoute['tier'], agent: parse(r.agent), ...(r.fallback !== null ? { fallback: parse(r.fallback) } : {}),
    ...(r.edited_at !== null ? { edited: { at: String(r.edited_at), by: String(r.edited_by ?? '') } } : {}),
  };
}

export function createAgentRouteRepository(c: StoreContext): AgentRouteRepository {
  return {
    list: () => c.db.all('SELECT caller, tier, agent, fallback, edited_at, edited_by FROM agent_routes ORDER BY caller, tier').map(routeOf),
    put(r) {
      c.db.run(`INSERT INTO agent_routes (caller, tier, agent, fallback, edited_at, edited_by) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (caller, tier) DO UPDATE SET agent = excluded.agent, fallback = excluded.fallback, edited_at = excluded.edited_at, edited_by = excluded.edited_by`,
      r.caller, r.tier, JSON.stringify(r.agent), r.fallback ? JSON.stringify(r.fallback) : null, r.edited?.at ?? null, r.edited?.by ?? null);
    },
    reset(caller, tier) {
      c.tx(() => {
        c.db.run('DELETE FROM agent_routes WHERE caller = ? AND tier = ?', caller, tier);
        const shipped = DEFAULT_AGENT_ROUTES.find((r) => r.caller === caller && r.tier === tier);
        if (shipped) seed(c.db, shipped);
      });
    },
  };
}
