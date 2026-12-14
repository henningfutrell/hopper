// The agent-call audit (issue #3322, design.md "The agent-call audit"): every agent-call record, from every part of the
// hopper, a page at a time, with its filters and a search over prompts and answers; and one record with its dialogue as
// turns. Through a UI session or an API token; the UI's audit view, the API and `hopper audit` read the same. Operator:
// Access decides as for a job's transcript (`terminal#can_attach`), for each job the records name; a record that names no
// job is the admin's, as the daily transcript archive is. Reads only: each read is recorded in the audit read log (issue
// #3323, `audit.read`), a list or a search with its filters; they change nothing else.
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Access } from '../../authz/service.ts';
import { filtersOf } from '../../domain/audit-reads.ts';
import type { Clock } from '../../domain/ports.ts';
import {
  AGENT_CALL_AUDIT_PAGE, AGENT_CALL_AUDIT_PAGE_MAX, auditCursor, auditCursorOf, auditFilterProblem, searchWords,
  type AgentCallAuditPage, type AgentCallAuditQuery, type AgentCallAuditRecord,
} from '../../domain/agent-call-audit.ts';
import { AGENT_CALL_CLASSES, AGENT_CALL_OUTCOMES, type AgentCallDialogue, type AgentCallRecord } from '../../domain/agent-calls.ts';
import { roleAllows } from '../../domain/types.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { recordAuditRead } from './audit-reads.ts';

/** Unpacked in zlib's thread pool, not on the event loop. */
const unpack = promisify(gunzip);

const text = (what: string) => z.string().min(1).max(300).optional().describe(what);
export const agentCallAuditQuery = z.strictObject({
  caller: text('the caller\'s subsystem: `questions` matches `questions` and each `questions:<level>`'),
  callee: text('the callee: its harness, provider, the model asked for or the model that served it'),
  class: z.enum(AGENT_CALL_CLASSES).optional().describe('`job` or `supporting`'),
  project: text('the project the call belongs to'),
  repo: text('the repository (`owner/name`, case ignored)'),
  job: text('the job id'),
  issue: text('the issue (`owner/name#N`, case ignored)'),
  outcome: z.enum(AGENT_CALL_OUTCOMES).optional().describe(`one of ${AGENT_CALL_OUTCOMES.join(', ')}`),
  since: text('the calls that started at this ISO time or after'),
  until: text('the calls that started before this ISO time'),
  q: text('words, each in the call\'s prompt, answers or error (case ignored)'),
  cursor: text('the `next` of the page before'),
  limit: z.coerce.number().int().min(1).max(AGENT_CALL_AUDIT_PAGE_MAX).optional().describe(`how many records at most (default ${AGENT_CALL_AUDIT_PAGE})`),
});
const idParams = z.object({ id: z.string().min(1).max(200) });

const ACCESS = 'Operator; Access decides as for a job\'s transcript (`terminal#can_attach`), for each job the records name; a record that names no job only an admin reads, as the daily transcript archive. Each read is recorded in the audit read log (issue #3323, `audit.read`); it changes nothing else.';
export const AGENT_CALL_AUDIT_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/agent-calls', tag: 'Jobs', summary: 'List the agent-call records', description: `Issue #3322: the agent-call records (issue #3317) of every part of the hopper — job agents, watcher runs, conductor turns, question and review levels, TL;DRs, fences, triage, completion model reviews, drafting, Jev, the gate router, plugins —, newest first, without their dialogues. The filters combine: \`caller\`, \`callee\`, \`class\`, \`project\`, \`repo\`, \`job\`, \`issue\`, \`outcome\`, the time range \`since\`/\`until\` and \`q\`, words that each must be in the call's prompt, answers or error. \`next\` is the \`cursor\` of the next, older page. An operator sees only the records that name a job. ${ACCESS}`, role: 'operator', query: agentCallAuditQuery, returns: '`AgentCallAuditPage` `{ calls, next? }`', errors: [400, 403] },
  { method: 'get', path: '/api/agent-calls/:id', tag: 'Jobs', summary: 'Read one agent-call record', description: `Issue #3322: the record (\`call\`: its caller, callee, class, scope, tokens, cost, times and outcome) and its dialogue as turns (\`dialogue\`: each a \`prompt\` and its \`parts\` — \`text\`, \`reasoning\`, \`tool\`, \`plan\`, \`subagent\` —, as the job's transcript reads them; \`truncated\` when turns were left out at the size cap), scrubbed of secrets. 404: no such record. ${ACCESS}`, role: 'operator', returns: '`AgentCallAuditRecord` `{ call, dialogue? }`', errors: [403, 404] },
];

/** The signed-in person who may read the audit: an operator at least. */
function reader(req: FastifyRequest): { userId: string; admin: boolean } {
  const s = signedInOf(req);
  if (!s) throw new HttpError(401, 'sign in to read the agent-call audit');
  if (!roleAllows(s.role, 'operator')) throw new HttpError(403, 'reading the agent-call audit needs the operator role');
  return { userId: s.userId, admin: roleAllows(s.role, 'admin') };
}

/** The page the query asks for. */
export function auditPage(store: Pick<TenantParts['store'], 'agentCalls'>, q: AgentCallAuditQuery, withJob: boolean): AgentCallAuditPage {
  const limit = q.limit ?? AGENT_CALL_AUDIT_PAGE, older = q.cursor ? auditCursor(q.cursor) : undefined;
  const words = searchWords(q.q);
  const calls = store.agentCalls.list({
    ...(q.caller ? { caller: q.caller } : {}), ...(q.callee ? { callee: q.callee } : {}), ...(q.class ? { class: q.class } : {}),
    ...(q.project ? { project: q.project } : {}), ...(q.repo ? { repo: q.repo } : {}), ...(q.jobId ? { jobId: q.jobId } : {}),
    ...(q.issue ? { issue: q.issue } : {}), ...(q.outcome ? { outcome: q.outcome } : {}), ...(q.since ? { since: q.since } : {}),
    ...(q.until ? { before: q.until } : {}), ...(words.length ? { words } : {}), ...(older ? { olderThan: older } : {}),
    ...(withJob ? { withJob } : {}), limit: limit + 1,
  });
  const page = calls.slice(0, limit), last = page[page.length - 1];
  return { calls: page, ...(calls.length > limit && last ? { next: auditCursorOf(last) } : {}) };
}

export function registerAgentCallAuditRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => TenantParts; access: Pick<Access, 'decideTerminal'>; clock: Clock }): void {
  /** Access asked once for each job the records name: a refusal refuses the read. */
  async function allow(userId: string, calls: readonly AgentCallRecord[]): Promise<void> {
    const jobs = [...new Set(calls.map((c) => c.scope.jobId).filter((j): j is string => j !== undefined))];
    for (const jobId of jobs) {
      const d = await o.access.decideTerminal(userId, { ownerId: userId, jobId });
      if (!d.allowed) throw new HttpError(403, `the agent-call audit is refused: ${d.reason}`);
    }
  }

  app.get('/api/agent-calls', async (req): Promise<AgentCallAuditPage> => {
    const who = reader(req);
    const given = parseWith(agentCallAuditQuery, req.query ?? {});
    const { job, ...rest } = given;
    const q: AgentCallAuditQuery = { ...rest, ...(job ? { jobId: job } : {}) };
    const problem = auditFilterProblem(q);
    if (problem) throw new HttpError(400, problem);
    const { store } = o.tenant(req);
    const page = auditPage(store, q, !who.admin);
    await allow(who.userId, page.calls);
    const filters = filtersOf(given);
    recordAuditRead(req, store, o.clock, { kind: 'calls', ...(job ? { jobId: job } : {}), ...(filters ? { filters } : {}), count: page.calls.length });
    return page;
  });

  app.get('/api/agent-calls/:id', async (req): Promise<AgentCallAuditRecord> => {
    const who = reader(req);
    const { id } = parseWith(idParams, req.params);
    const { store } = o.tenant(req);
    const call = store.agentCalls.get(id);
    if (!call) throw new HttpError(404, `agent call ${id} not found`);
    if (call.scope.jobId === undefined && !who.admin) throw new HttpError(403, 'an agent call that names no job is the admin\'s to read');
    await allow(who.userId, [call]);
    const packed = store.agentCalls.dialogue(id);
    const dialogue = packed ? JSON.parse((await unpack(packed)).toString('utf8')) as AgentCallDialogue : undefined;
    recordAuditRead(req, store, o.clock, { kind: 'call', record: id, ...(call.scope.jobId ? { jobId: call.scope.jobId } : {}) });
    return { call, ...(dialogue ? { dialogue } : {}) };
  });
}
