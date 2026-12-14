// The agent-call records (issue #3317, tenant migration 128; `route`, issue #3329, migration 132): one row per agent or model call, written `started` before the
// call and completed once after it. The caller, callee, scope, use and usage event links as JSON; the dialogue gzip-compressed,
// as base64 text (as `job_checkpoints` keeps a session). Append-only: `finish` completes only a `started` row, and only `prune`
// removes one.
import { gunzipSync } from 'node:zlib';
import { agentCallSearchText } from '../domain/agent-call-audit.ts';
import type { AgentCallDialogue, AgentCallFinish, AgentCallUse, AgentCallQuery, AgentCallRecord, AgentCallRepository } from '../domain/agent-calls.ts';
import { parse, type StoreContext } from './context.ts';
import type { Db, Param, Row } from './db.ts';

export const AGENT_CALL_TABLE = `CREATE TABLE IF NOT EXISTS agent_calls (
    id TEXT PRIMARY KEY, class TEXT NOT NULL, subsystem TEXT NOT NULL, caller TEXT NOT NULL, callee TEXT NOT NULL, scope TEXT NOT NULL, job_id TEXT,
    started_at TEXT NOT NULL, deadline_at TEXT NOT NULL, ended_at TEXT, outcome TEXT NOT NULL, error TEXT, use_json TEXT, usage_events TEXT NOT NULL DEFAULT '[]',
    dialogue TEXT, dialogue_bytes BIGINT, truncated INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS agent_calls_started ON agent_calls (started_at, id);
  CREATE INDEX IF NOT EXISTS agent_calls_job ON agent_calls (job_id, started_at);
  CREATE INDEX IF NOT EXISTS agent_calls_open ON agent_calls (deadline_at) WHERE outcome = 'started'`;

/** The searchable text of each record (issue #3322, the audit's search), lower case. A nullable column: the build before names its columns when it writes. */
export const AGENT_CALL_SEARCH_COLUMN = 'ALTER TABLE agent_calls ADD COLUMN IF NOT EXISTS search_text TEXT';

/** The migration of the search column: the column, and the text of each complete record kept before it. */
export function addAgentCallSearchText(db: Db): void {
  db.exec(AGENT_CALL_SEARCH_COLUMN);
  for (const r of db.all('SELECT id, dialogue, error FROM agent_calls WHERE search_text IS NULL AND outcome <> \'started\'')) {
    let d: AgentCallDialogue | undefined;
    try { d = r.dialogue === null ? undefined : JSON.parse(gunzipSync(Buffer.from(String(r.dialogue), 'base64')).toString('utf8')) as AgentCallDialogue; } catch { d = undefined; }
    db.run('UPDATE agent_calls SET search_text = ? WHERE id = ?', agentCallSearchText(d, r.error === null ? undefined : String(r.error)), String(r.id));
  }
}

/** The most rows one list answers. */
export const AGENT_CALL_LIST_MAX = 500;

const CUT_OFF = 'the hopper stopped during the call';
const COLUMNS = 'id, class, subsystem, caller, callee, scope, job_id, started_at, deadline_at, ended_at, outcome, error, use_json, usage_events, dialogue_bytes, truncated, route';

function recordOf(r: Row): AgentCallRecord {
  const ended = r.ended_at === null ? undefined : String(r.ended_at);
  return {
    id: String(r.id), class: String(r.class) as AgentCallRecord['class'], caller: parse(r.caller), callee: parse(r.callee), scope: parse(r.scope),
    startedAt: String(r.started_at), deadlineAt: String(r.deadline_at), outcome: String(r.outcome) as AgentCallRecord['outcome'],
    ...(ended ? { endedAt: ended, durationMs: Math.max(0, Date.parse(ended) - Date.parse(String(r.started_at))) } : {}),
    ...(r.error !== null ? { error: String(r.error) } : {}), ...(r.use_json !== null ? { use: parse(r.use_json) } : {}),
    usageEvents: parse(r.usage_events), ...(r.dialogue_bytes !== null ? { dialogueBytes: Number(r.dialogue_bytes) } : {}), ...(Number(r.truncated) === 1 ? { truncated: true as const } : {}),
    ...(r.route !== null && r.route !== undefined ? { route: parse(r.route) } : {}),
  };
}

/** The audit's filters (issue #3322) as conditions. */
function auditWhere(q: AgentCallQuery, where: string[], params: Param[]): void {
  if (q.withJob) where.push('job_id IS NOT NULL');
  if (q.caller !== undefined) { where.push('(subsystem = ? OR starts_with(subsystem, ?))'); params.push(q.caller, `${q.caller}:`); }
  if (q.callee !== undefined) {
    where.push("? IN (callee::jsonb->>'harness', callee::jsonb->>'provider', callee::jsonb->>'requestedModel', callee::jsonb->>'model')");
    params.push(q.callee);
  }
  if (q.project !== undefined) { where.push("scope::jsonb->>'project' = ?"); params.push(q.project); }
  if (q.repo !== undefined) { where.push("lower(scope::jsonb->>'repo') = lower(?)"); params.push(q.repo); }
  if (q.issue !== undefined) { where.push("lower(scope::jsonb->>'issue') = lower(?)"); params.push(q.issue); }
  for (const w of q.words ?? []) { where.push('strpos(search_text, ?) > 0'); params.push(w); }
  if (q.olderThan) { where.push('(started_at, id) < (?, ?)'); params.push(q.olderThan.startedAt, q.olderThan.id); }
}

export function createAgentCallRepository(c: StoreContext): AgentCallRepository {
  return {
    start(s) {
      c.db.run(`INSERT INTO agent_calls (id, class, subsystem, caller, callee, scope, job_id, started_at, deadline_at, outcome, route) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'started', ?)`,
        s.id, s.class, s.caller.subsystem, JSON.stringify(s.caller), JSON.stringify(s.callee), JSON.stringify(s.scope), s.scope.jobId ?? null, s.startedAt, s.deadlineAt, s.route ? JSON.stringify(s.route) : null);
    },
    finish(id, f: AgentCallFinish) {
      return c.tx(() => {
        const r = c.db.get("SELECT callee, route FROM agent_calls WHERE id = ? AND outcome = 'started'", id);
        if (!r) return false;
        const callee = f.callee ? JSON.stringify({ ...parse<object>(r.callee), ...f.callee }) : String(r.callee);
        c.db.run(`UPDATE agent_calls SET ended_at = ?, outcome = ?, error = ?, callee = ?, use_json = ?, usage_events = ?, dialogue = ?, dialogue_bytes = ?, truncated = ?, search_text = ?, route = ?
          WHERE id = ? AND outcome = 'started'`,
        f.endedAt, f.outcome, f.error ?? null, callee, f.use ? JSON.stringify(f.use) : null, JSON.stringify(f.usageEvents ?? []),
        f.dialogue ? f.dialogue.toString('base64') : null, f.dialogueBytes ?? null, f.truncated ? 1 : 0, f.searchText ?? (f.error ? f.error.toLowerCase() : null), f.route ? JSON.stringify(f.route) : (r.route === null || r.route === undefined ? null : String(r.route)), id);
        return true;
      });
    },
    cutOff(at) {
      return c.db.run("UPDATE agent_calls SET outcome = 'cut_off', ended_at = ?, error = ?, search_text = ? WHERE outcome = 'started' AND deadline_at < ?", at, CUT_OFF, CUT_OFF, at).changes;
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
      auditWhere(q, where, params);
      const limit = Math.min(Math.max(1, q.limit ?? 100), AGENT_CALL_LIST_MAX);
      return c.db.all(`SELECT ${COLUMNS} FROM agent_calls ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY started_at DESC, id DESC LIMIT ?`, ...params, limit).map(recordOf);
    },
    prune(before) {
      return c.db.run("DELETE FROM agent_calls WHERE outcome <> 'started' AND started_at < ?", before).changes;
    },
    spend(q) {
      const where = ["class = 'supporting'", "outcome <> 'started'"], params: Param[] = [];
      if (q.since !== undefined) { where.push('started_at >= ?'); params.push(q.since); }
      if (q.before !== undefined) { where.push('started_at < ?'); params.push(q.before); }
      if (q.jobIds !== undefined) {
        if (q.jobIds.length === 0) return [];
        where.push(`job_id IN (${q.jobIds.map(() => '?').join(', ')})`); params.push(...q.jobIds);
      }
      return c.db.all(`SELECT id, subsystem, job_id, started_at, callee, use_json FROM agent_calls WHERE ${where.join(' AND ')} ORDER BY started_at, id`, ...params).map((r) => {
        const callee = parse<{ model?: string; requestedModel?: string }>(r.callee), model = callee.model ?? callee.requestedModel;
        return {
          id: String(r.id), subsystem: String(r.subsystem), startedAt: String(r.started_at), ...(r.job_id !== null ? { jobId: String(r.job_id) } : {}),
          ...(model ? { model } : {}), ...(r.use_json !== null ? { use: parse<AgentCallUse>(r.use_json) } : {}),
        };
      });
    },
    jobsEndedSince: (at) => c.db.all('SELECT DISTINCT job_id FROM agent_calls WHERE ended_at > ?', at).map((r) => (r.job_id === null ? null : String(r.job_id))),
  };
}
