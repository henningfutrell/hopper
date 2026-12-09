// The agent-call records (issue #3317, tenant migration 128): one row per agent or model call, written `started` before the
// call and completed once after it. The caller, callee, scope, use and usage event links as JSON; the dialogue gzip-compressed,
// as base64 text (as `job_checkpoints` keeps a session). Append-only: `finish` completes only a `started` row, and only `prune`
// removes one.
import type { AgentCallFinish, AgentCallQuery, AgentCallRecord, AgentCallRepository } from '../domain/agent-calls.ts';
import { parse, type StoreContext } from './context.ts';
import type { Param, Row } from './db.ts';

export const AGENT_CALL_TABLE = `CREATE TABLE IF NOT EXISTS agent_calls (
    id TEXT PRIMARY KEY, class TEXT NOT NULL, subsystem TEXT NOT NULL, caller TEXT NOT NULL, callee TEXT NOT NULL, scope TEXT NOT NULL, job_id TEXT,
    started_at TEXT NOT NULL, deadline_at TEXT NOT NULL, ended_at TEXT, outcome TEXT NOT NULL, error TEXT, use_json TEXT, usage_events TEXT NOT NULL DEFAULT '[]',
    dialogue TEXT, dialogue_bytes BIGINT, truncated INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS agent_calls_started ON agent_calls (started_at, id);
  CREATE INDEX IF NOT EXISTS agent_calls_job ON agent_calls (job_id, started_at);
  CREATE INDEX IF NOT EXISTS agent_calls_open ON agent_calls (deadline_at) WHERE outcome = 'started'`;

/** The most rows one list answers. */
export const AGENT_CALL_LIST_MAX = 500;

const COLUMNS = 'id, class, subsystem, caller, callee, scope, job_id, started_at, deadline_at, ended_at, outcome, error, use_json, usage_events, dialogue_bytes, truncated';

function recordOf(r: Row): AgentCallRecord {
  const ended = r.ended_at === null ? undefined : String(r.ended_at);
  return {
    id: String(r.id), class: String(r.class) as AgentCallRecord['class'], caller: parse(r.caller), callee: parse(r.callee), scope: parse(r.scope),
    startedAt: String(r.started_at), deadlineAt: String(r.deadline_at), outcome: String(r.outcome) as AgentCallRecord['outcome'],
    ...(ended ? { endedAt: ended, durationMs: Math.max(0, Date.parse(ended) - Date.parse(String(r.started_at))) } : {}),
    ...(r.error !== null ? { error: String(r.error) } : {}), ...(r.use_json !== null ? { use: parse(r.use_json) } : {}),
    usageEvents: parse(r.usage_events), ...(r.dialogue_bytes !== null ? { dialogueBytes: Number(r.dialogue_bytes) } : {}), ...(Number(r.truncated) === 1 ? { truncated: true as const } : {}),
  };
}

export function createAgentCallRepository(c: StoreContext): AgentCallRepository {
  return {
    start(s) {
      c.db.run(`INSERT INTO agent_calls (id, class, subsystem, caller, callee, scope, job_id, started_at, deadline_at, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'started')`,
        s.id, s.class, s.caller.subsystem, JSON.stringify(s.caller), JSON.stringify(s.callee), JSON.stringify(s.scope), s.scope.jobId ?? null, s.startedAt, s.deadlineAt);
    },
    finish(id, f: AgentCallFinish) {
      return c.tx(() => {
        const r = c.db.get("SELECT callee FROM agent_calls WHERE id = ? AND outcome = 'started'", id);
        if (!r) return false;
        const callee = f.callee ? JSON.stringify({ ...parse<object>(r.callee), ...f.callee }) : String(r.callee);
        c.db.run(`UPDATE agent_calls SET ended_at = ?, outcome = ?, error = ?, callee = ?, use_json = ?, usage_events = ?, dialogue = ?, dialogue_bytes = ?, truncated = ?
          WHERE id = ? AND outcome = 'started'`,
        f.endedAt, f.outcome, f.error ?? null, callee, f.use ? JSON.stringify(f.use) : null, JSON.stringify(f.usageEvents ?? []),
        f.dialogue ? f.dialogue.toString('base64') : null, f.dialogueBytes ?? null, f.truncated ? 1 : 0, id);
        return true;
      });
    },
    cutOff(at) {
      return c.db.run("UPDATE agent_calls SET outcome = 'cut_off', ended_at = ?, error = ? WHERE outcome = 'started' AND deadline_at < ?", at, 'the hopper stopped during the call', at).changes;
    },
    get(id) {
      const r = c.db.get(`SELECT ${COLUMNS} FROM agent_calls WHERE id = ?`, id);
      return r ? recordOf(r) : undefined;
    },
    dialogue(id) {
      const r = c.db.get('SELECT dialogue FROM agent_calls WHERE id = ?', id);
      return r && r.dialogue !== null ? Buffer.from(String(r.dialogue), 'base64') : undefined;
    },
    list(q: AgentCallQuery = {}) {
      const where: string[] = [], params: Param[] = [];
      if (q.jobId !== undefined) { where.push('job_id = ?'); params.push(q.jobId); }
      if (q.noJob) where.push('job_id IS NULL');
      if (q.subsystem !== undefined) { where.push('subsystem = ?'); params.push(q.subsystem); }
      if (q.class !== undefined) { where.push('class = ?'); params.push(q.class); }
      if (q.outcome !== undefined) { where.push('outcome = ?'); params.push(q.outcome); }
      if (q.since !== undefined) { where.push('started_at >= ?'); params.push(q.since); }
      if (q.before !== undefined) { where.push('started_at < ?'); params.push(q.before); }
      const limit = Math.min(Math.max(1, q.limit ?? 100), AGENT_CALL_LIST_MAX);
      return c.db.all(`SELECT ${COLUMNS} FROM agent_calls ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY started_at DESC, id DESC LIMIT ?`, ...params, limit).map(recordOf);
    },
    prune(before) {
      return c.db.run("DELETE FROM agent_calls WHERE outcome <> 'started' AND started_at < ?", before).changes;
    },
    jobsEndedSince: (at) => c.db.all('SELECT DISTINCT job_id FROM agent_calls WHERE ended_at > ?', at).map((r) => (r.job_id === null ? null : String(r.job_id))),
  };
}
