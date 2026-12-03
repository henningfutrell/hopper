// The usage events (issue #3019, tenant migration 112): one row per model call of a job's harness, counts and identifiers
// only — no column holds text of a prompt or an answer. An event read again (the same job, session and id) is passed over,
// so a session read at each checkpoint, or again on another machine, keeps each call once. The cost is NUMERIC: never rounded.
import type { UsageEvent, UsageEventRepository } from '../domain/usage-events.ts';
import type { StoreContext } from './context.ts'; import { usagePull, usageStatsSums } from './usage-stats.ts';
import type { Param, Row } from './db.ts';

export const USAGE_EVENT_TABLE = `
  CREATE TABLE usage_events (
    job_id TEXT NOT NULL, session TEXT NOT NULL, id TEXT NOT NULL, at TEXT, read_at TEXT NOT NULL, harness TEXT NOT NULL, source TEXT NOT NULL,
    provider TEXT, requested_model TEXT, model TEXT NOT NULL, effort TEXT, speed TEXT, turn TEXT, machine_id TEXT, account TEXT,
    input BIGINT NOT NULL, output BIGINT NOT NULL, cache_read BIGINT NOT NULL, cache_write BIGINT NOT NULL, cache_write_1h BIGINT NOT NULL,
    reasoning BIGINT NOT NULL, duration_ms BIGINT, status TEXT, retries INTEGER NOT NULL, tool_calls INTEGER NOT NULL, cost_usd NUMERIC,
    PRIMARY KEY (job_id, session, id)
  );
  CREATE INDEX usage_events_at ON usage_events (COALESCE(at, read_at), id)`;

/** Tenant migration 114 (issue #3020 part 6): the service tier of each call, where its harness reports it. A column only: the build before writes its columns by name, and never reads it. */
export const USAGE_EVENT_SERVICE_TIER = 'ALTER TABLE usage_events ADD COLUMN service_tier TEXT';

/**
 * Tenant migration 118 (issue #3020 part 8): the time after which an event goes, when its job's routing policy keeps its usage
 * events fewer days than the settings do. A column only: the build before writes its columns by name, and never reads it.
 */
export const USAGE_EVENT_PRUNE_AFTER = 'ALTER TABLE usage_events ADD COLUMN prune_after TEXT';

/**
 * Tenant migration 119 (issue #3023 part 20): each call's tool hash, 16 hex characters of its tool uses, never their text.
 * A column only: the build before writes its columns by name, and never reads it.
 */
export const USAGE_EVENT_TOOL_HASH = 'ALTER TABLE usage_events ADD COLUMN tool_hash TEXT';

/**
 * Tenant migration 120 (issue #3023 part 23): the hash of the prompt each call was the first to answer, 16 hex characters,
 * never its text. A column only: the build before writes its columns by name, and never reads it.
 */
export const USAGE_EVENT_PROMPT_HASH = 'ALTER TABLE usage_events ADD COLUMN prompt_hash TEXT';

/** Every column, in the order `add` writes them. */
export const USAGE_EVENT_COLUMNS = ['job_id', 'session', 'id', 'at', 'read_at', 'harness', 'source', 'provider', 'requested_model', 'model', 'effort', 'speed', 'turn', 'machine_id', 'account',
  'input', 'output', 'cache_read', 'cache_write', 'cache_write_1h', 'reasoning', 'duration_ms', 'status', 'retries', 'tool_calls', 'cost_usd', 'service_tier', 'prune_after', 'tool_hash', 'prompt_hash'] as const;

const values = (e: UsageEvent, days: number | undefined): Param[] => [e.jobId, e.session, e.id, e.at ?? null, e.readAt, e.harness, e.source, e.provider ?? null, e.requestedModel ?? null, e.model,
  e.effort ?? null, e.speed ?? null, e.turn ?? null, e.machineId ?? null, e.account ?? null, e.input, e.output, e.cacheRead, e.cacheWrite, e.cacheWrite1h ?? 0, e.reasoning ?? 0,
  e.durationMs ?? null, e.status ?? null, e.retries ?? 0, e.toolCalls ?? 0, e.costUsd ?? null, e.serviceTier ?? null,
  days ? new Date(Date.parse(e.at ?? e.readAt) + days * 86_400_000).toISOString() : null, e.toolHash ?? null, e.promptHash ?? null];

const opt = (k: string, v: unknown): Record<string, string> => (v !== null && v !== undefined ? { [k]: String(v) } : {});
const pos = (k: string, v: unknown): Record<string, number> => (Number(v) ? { [k]: Number(v) } : {});

function eventOf(r: Row): UsageEvent {
  return {
    jobId: String(r.job_id), session: String(r.session), id: String(r.id), readAt: String(r.read_at), harness: String(r.harness) as UsageEvent['harness'],
    source: String(r.source) as UsageEvent['source'], model: String(r.model), ...opt('at', r.at), ...opt('provider', r.provider), ...opt('requestedModel', r.requested_model),
    ...opt('effort', r.effort), ...opt('speed', r.speed), ...opt('turn', r.turn), ...opt('machineId', r.machine_id), ...opt('account', r.account),
    input: Number(r.input), output: Number(r.output), cacheRead: Number(r.cache_read), cacheWrite: Number(r.cache_write), ...pos('cacheWrite1h', r.cache_write_1h),
    ...pos('reasoning', r.reasoning), ...(r.duration_ms !== null ? { durationMs: Number(r.duration_ms) } : {}), ...(r.status !== null ? { status: String(r.status) as 'ok' | 'error' } : {}),
    ...pos('retries', r.retries), ...pos('toolCalls', r.tool_calls), ...(r.cost_usd !== null ? { costUsd: Number(r.cost_usd) } : {}),
    ...opt('serviceTier', r.service_tier), ...opt('toolHash', r.tool_hash), ...opt('promptHash', r.prompt_hash),
  };
}

/** The most rows one page answers. */
export const USAGE_EVENT_PAGE_MAX = 500;

export function createUsageEventRepository(c: StoreContext): UsageEventRepository {
  return {
    add(events, retentionDays) {
      if (events.length === 0) return 0;
      return c.tx(() => {
        // One read of the ids kept, then only the new events written: a long session's checkpoint writes only its new calls.
        // A call the receiver kept first (part 4) takes its tool calls, tool hash and prompt hash from the session log, which reads them; nothing else.
        const kept = new Map<string, string>();
        for (const [job = '', session = ''] of [...new Set(events.map((e) => `${e.jobId}\n${e.session}`))].map((k) => k.split('\n'))) {
          for (const r of c.db.all('SELECT id, source FROM usage_events WHERE job_id = ? AND session = ?', job, session)) kept.set(`${job}\n${session}\n${String(r.id)}`, String(r.source));
        }
        let added = 0;
        for (const e of events) {
          const key = `${e.jobId}\n${e.session}\n${e.id}`, was = kept.get(key);
          if (was === 'otel' && e.source === 'log' && (e.toolCalls || e.promptHash)) c.db.run('UPDATE usage_events SET tool_calls = ?, tool_hash = ?, prompt_hash = ? WHERE job_id = ? AND session = ? AND id = ?', e.toolCalls ?? 0, e.toolHash ?? null, e.promptHash ?? null, e.jobId, e.session, e.id);
          if (was !== undefined) continue;
          kept.set(key, e.source);
          c.db.run(`INSERT INTO usage_events (${USAGE_EVENT_COLUMNS.join(', ')}) VALUES (${USAGE_EVENT_COLUMNS.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING`, ...values(e, retentionDays));
          added++;
        }
        return added;
      });
    },
    markPrompt(jobId, session, since, sources, promptHash) {
      if (sources.length === 0) return false;
      const at = 'COALESCE(at, read_at)', where = `job_id = ? AND session = ? AND ${at} >= ? AND prompt_hash IS NULL AND source IN (${sources.map(() => '?').join(', ')})`;
      return c.db.run(`UPDATE usage_events SET prompt_hash = ? WHERE job_id = ? AND session = ? AND id = (SELECT id FROM usage_events WHERE ${where} ORDER BY ${at}, id LIMIT 1)`,
        promptHash, jobId, session, jobId, session, since, ...sources).changes > 0;
    },
    stats: (q) => usageStatsSums(c.db, q), pull: (q) => usagePull(c.db, q, eventOf),
    prune: (before, now) => c.db.run('DELETE FROM usage_events WHERE COALESCE(at, read_at) < ? OR prune_after < ?', before, now).changes,
    jobIds(since) {
      if (since === undefined) return c.db.all('SELECT DISTINCT job_id FROM usage_events').map((r) => String(r.job_id));
      return c.db.all('SELECT DISTINCT job_id FROM usage_events WHERE COALESCE(at, read_at) >= ?', since).map((r) => String(r.job_id));
    },
    windowTotals(windows, jobIds) {
      // One statement for every window (the spike pass, issue #3023): a sum per window, over the index of the times.
      if (windows.length === 0 || jobIds?.length === 0) return windows.map(() => ({ tokens: 0, costUsd: 0 }));
      const at = 'COALESCE(at, read_at)', inWindow = `${at} > ? AND ${at} <= ?`, args: Param[] = [];
      const sums = windows.map((w, i) => {
        args.push(w.from, w.to, w.from, w.to);
        return `SUM(CASE WHEN ${inWindow} THEN input + output + cache_read + cache_write ELSE 0 END) AS t${i}, SUM(CASE WHEN ${inWindow} THEN COALESCE(cost_usd, 0) ELSE 0 END) AS c${i}`;
      });
      const where = [`(${windows.map((w) => { args.push(w.from, w.to); return `(${inWindow})`; }).join(' OR ')})`];
      if (jobIds) { where.push(`job_id IN (${jobIds.map(() => '?').join(', ')})`); args.push(...jobIds); }
      const r = c.db.get(`SELECT ${sums.join(', ')} FROM usage_events WHERE ${where.join(' AND ')}`, ...args);
      return windows.map((_, i) => ({ tokens: Number(r?.[`t${i}`] ?? 0), costUsd: Number(r?.[`c${i}`] ?? 0) }));
    },
    list(q = {}) {
      const where: string[] = [], args: Param[] = [];
      const at = 'COALESCE(at, read_at)';
      if (q.jobId !== undefined) { where.push('job_id = ?'); args.push(q.jobId); }
      if (q.jobIds !== undefined) { if (q.jobIds.length === 0) return []; where.push(`job_id IN (${q.jobIds.map(() => '?').join(', ')})`); args.push(...q.jobIds); }
      if (q.harness !== undefined) { where.push('harness = ?'); args.push(q.harness); }
      if (q.model !== undefined) { where.push('model = ?'); args.push(q.model); }
      if (q.since !== undefined) { where.push(`${at} >= ?`); args.push(q.since); }
      if (q.until !== undefined) { where.push(`${at} < ?`); args.push(q.until); }
      if (q.before !== undefined) {
        const cut = q.before.lastIndexOf('|');
        where.push(`(${at} < ? OR (${at} = ? AND id < ?))`);
        args.push(q.before.slice(0, cut), q.before.slice(0, cut), q.before.slice(cut + 1));
      }
      const limit = Math.min(Math.max(1, q.limit ?? USAGE_EVENT_PAGE_MAX), USAGE_EVENT_PAGE_MAX);
      const sql = `SELECT * FROM usage_events${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${at} DESC, id DESC LIMIT ${limit}`;
      return c.db.all(sql, ...args).map(eventOf);
    },
    minuteTotals(from, to, jobIds) {
      // The "would have fired" preview (issue #3023): one statement, a sum per minute; an event counts in the minute at or after its time.
      if (jobIds?.length === 0) return [];
      const at = 'COALESCE(at, read_at)', args: Param[] = [from, to];
      const jobs = jobIds ? ` AND job_id IN (${jobIds.map(() => '?').join(', ')})` : '';
      if (jobIds) args.push(...jobIds);
      return c.db.all(`SELECT ceil(extract(epoch FROM ${at}::timestamptz) / 60)::bigint AS minute, SUM(input + output + cache_read + cache_write) AS tokens,
        SUM(COALESCE(cost_usd, 0)) AS cost FROM usage_events WHERE ${at} > ? AND ${at} <= ?${jobs} GROUP BY 1`, ...args)
        .map((r) => ({ minute: Number(r.minute), tokens: Number(r.tokens), costUsd: Number(r.cost) }));
    },
    modelBaseline(models, since, until, jobIds) {
      // The rogue prompt rule's reasoning baseline (issue #3023 part 16): one statement, a count per model.
      if (models.length === 0 || jobIds?.length === 0) return [];
      const at = 'COALESCE(at, read_at)', args: Param[] = [...models, since, until];
      const jobs = jobIds ? ` AND job_id IN (${jobIds.map(() => '?').join(', ')})` : '';
      if (jobIds) args.push(...jobIds);
      return c.db.all(`SELECT model, COUNT(*) AS calls, COUNT(*) FILTER (WHERE reasoning > 0) AS reasoning_calls FROM usage_events
        WHERE model IN (${models.map(() => '?').join(', ')}) AND ${at} >= ? AND ${at} < ?${jobs} GROUP BY model ORDER BY model`, ...args)
        .map((r) => ({ model: String(r.model), calls: Number(r.calls), reasoningCalls: Number(r.reasoning_calls) }));
    },
    contextBaseline(since, until, jobIds) {
      // The rogue prompt rule's size baseline (issue #3023 part 17): one statement, a count and a median.
      if (jobIds?.length === 0) return { calls: 0, median: 0 };
      const at = 'COALESCE(at, read_at)', args: Param[] = [since, until];
      const jobs = jobIds ? ` AND job_id IN (${jobIds.map(() => '?').join(', ')})` : '';
      if (jobIds) args.push(...jobIds);
      const r = c.db.get(`SELECT COUNT(*) AS calls, COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY input + cache_read + cache_write), 0) AS median
        FROM usage_events WHERE ${at} >= ? AND ${at} < ?${jobs}`, ...args);
      return { calls: Number(r?.calls ?? 0), median: Number(r?.median ?? 0) };
    },
    minuteBaseline(since, until, jobIds) {
      // The spike rule per job's usual minute (issue #3023 part 22): one statement, the medians of the sums per job and minute.
      if (jobIds?.length === 0) return { minutes: 0, tokens: 0, costUsd: 0 };
      const at = 'COALESCE(at, read_at)', args: Param[] = [since, until];
      const jobs = jobIds ? ` AND job_id IN (${jobIds.map(() => '?').join(', ')})` : '';
      if (jobIds) args.push(...jobIds);
      const r = c.db.get(`SELECT COUNT(*) AS minutes, COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY tokens), 0) AS tokens, COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY cost), 0) AS cost
        FROM (SELECT SUM(input + output + cache_read + cache_write) AS tokens, SUM(COALESCE(cost_usd, 0)) AS cost FROM usage_events
        WHERE ${at} >= ? AND ${at} < ?${jobs} GROUP BY job_id, floor(extract(epoch FROM ${at}::timestamptz) / 60)) AS m`, ...args);
      return { minutes: Number(r?.minutes ?? 0), tokens: Number(r?.tokens ?? 0), costUsd: Number(r?.cost ?? 0) };
    },
    seenBaseline(models, harnesses, since, until, jobIds) {
      // The rogue prompt rule's new model or harness baseline (issue #3023 part 18): one statement, a count and the names it used.
      if (jobIds?.length === 0) return { calls: 0, models: [], harnesses: [] };
      const at = 'COALESCE(at, read_at)', among = (col: string, names: readonly string[]): string => (names.length ? `${col} IN (${names.map(() => '?').join(', ')})` : 'FALSE');
      const args: Param[] = [...models, ...harnesses, since, until];
      const jobs = jobIds ? ` AND job_id IN (${jobIds.map(() => '?').join(', ')})` : '';
      if (jobIds) args.push(...jobIds);
      const r = c.db.get(`SELECT COUNT(*) AS calls, COALESCE(string_agg(DISTINCT model, chr(10) ORDER BY model) FILTER (WHERE ${among('model', models)}), '') AS models,
        COALESCE(string_agg(DISTINCT harness, chr(10) ORDER BY harness) FILTER (WHERE ${among('harness', harnesses)}), '') AS harnesses
        FROM usage_events WHERE ${at} >= ? AND ${at} < ?${jobs}`, ...args);
      const names = (v: unknown): string[] => (v ? String(v).split('\n') : []);
      return { calls: Number(r?.calls ?? 0), models: names(r?.models), harnesses: names(r?.harnesses) };
    },
    replayCalls(since, until, limit) {
      const at = 'COALESCE(at, read_at)';
      return c.db.all(`SELECT job_id, id, ${at} AS at, input + output + cache_read + cache_write AS tokens, COALESCE(cost_usd, 0) AS cost, retries, model, requested_model,
        harness, reasoning, input, output, cache_read, cache_write, tool_hash, prompt_hash FROM usage_events WHERE ${at} >= ? AND ${at} <= ? ORDER BY job_id, ${at}, id LIMIT ?`, since, until, limit)
        .map((r) => ({ jobId: String(r.job_id), id: String(r.id), at: String(r.at), tokens: Number(r.tokens), costUsd: Number(r.cost), retries: Number(r.retries), model: String(r.model), ...opt('requestedModel', r.requested_model),
          harness: String(r.harness), reasoning: Number(r.reasoning),
          input: Number(r.input), output: Number(r.output), cacheRead: Number(r.cache_read), cacheWrite: Number(r.cache_write), ...opt('toolHash', r.tool_hash), ...opt('promptHash', r.prompt_hash) }));
    },
  };
}
