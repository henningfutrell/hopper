// A running job's pin refusals (issue #3176 part 14, design.md "MCP tool pinning"): the pin gateway on the job's machine
// (`hopper-mcp-pin`, src/github-proxy/mcp-pin-script.ts) says which tool it left out of a `tools/list` answer or whose call
// it refused, outside the UI session, on the hopper's own URL and behind the Host guard, like the heavy-step gate
// (job-heavy.ts). The hopper records it on the job as `job.mcp_tool_refused`, so a person sees it on the job's timeline.
//
//   POST /job/mcp-pin   `Authorization: Bearer <the job's proxy token>`; JSON `{ server, kind, tool?, hash? }`:
//     server   a server of the user's MCP registry;
//     kind     `left_out` (its hash is not its pin, or it has no pin) or `refused` (a call of a tool not listed with its pin);
//     tool     the tool's name, when it is a plain MCP tool name; hash  the tool's hash, for `left_out`.
//   204 recorded, or recorded before. Each record once per job, server, tool, kind and hash while the hopper runs, and at
//   most JOB_RECORDS for one job.
//
// Only while the job is at work and the `toolPinning` security control is on for its work: 401 the token is no job's, or its
// job is not at work; 409 pinning is off, or the server is not in the registry; 400 a bad call. It changes no job, question,
// webhook or setting: it only records.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MCP_SERVER_NAME, MCP_TOOL_PIN } from '../domain/mcp-registry.ts';
import { effectiveSecurityControls } from '../domain/security-controls.ts';
import type { JobStatus } from '../domain/types.ts';
import { parseProxyToken } from '../github-proxy/token.ts';
import type { Tenants } from './tenants.ts';

export const JOB_MCP_PIN_PATH = '/job/mcp-pin';
/** A tool's name the hopper records: MCP's own form of a name. Any other is recorded with no name. */
export const MCP_TOOL_NAME = /^[A-Za-z0-9_./-]{1,128}$/;
/** At most this many records for one job; past it, the gateway still refuses, and the hopper records no more. */
export const JOB_RECORDS = 50;
/** How many jobs the hopper keeps records of in memory; past it, it starts again. */
const JOBS_KEPT = 1000;
const AT_WORK: readonly JobStatus[] = ['running', 'waiting_answer', 'waiting_on'];
const BEARER = /^Bearer\s+(\S+)$/i;

const body = z.strictObject({
  server: z.string().regex(MCP_SERVER_NAME),
  kind: z.enum(['left_out', 'refused']),
  tool: z.string().regex(MCP_TOOL_NAME).optional(),
  hash: z.string().regex(MCP_TOOL_PIN).optional(),
});

export function jobMcpPinRoutes(app: FastifyInstance, o: { tenants: Tenants }): void {
  const kept = new Map<string, Set<string>>();
  app.post(JOB_MCP_PIN_PATH, async (req, reply) => {
    const say = (status: number, text: string) => reply.code(status).type('text/plain; charset=utf-8').send(`${text}\n`);
    const parts = parseProxyToken(BEARER.exec(req.headers.authorization ?? '')?.[1] ?? '');
    const t = parts ? o.tenants.user(parts.userId) : undefined;
    const job = parts && t?.githubProxy.user.holds(parts) ? t.githubProxy.user.job(parts.jobId) : undefined;
    if (!t || !job) return say(401, 'no: the token is not a job\'s of this hopper. A job asks with its own HOPPER_TOKEN_FILE.');
    if (!AT_WORK.includes(job.status)) return say(401, `no: job ${job.id} is ${job.status}, not at work: only a job at work records a refused tool.`);
    const b = body.safeParse(req.body ?? {});
    if (!b.success) return say(400, `no: ${b.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')}`);
    const { server, kind, tool, hash } = b.data;
    const repo = job.source?.repo, controls = t.store.settings.getSecurityControls();
    const machine = job.laneId?.split('/lane-')[0];
    const pinning = effectiveSecurityControls(controls, { repo, machine }).toolPinning.on
      || (machine === undefined && Object.keys(controls.machines).some((m) => effectiveSecurityControls(controls, { repo, machine: m }).toolPinning.on));
    if (!pinning) return say(409, `no: tool pinning is off for job ${job.id}: there is nothing to record.`);
    if (!Object.hasOwn(t.store.settings.getMcpRegistry().servers, server)) return say(409, `no: ${server} is not a server of the MCP registry.`);
    const jobKey = `${parts!.userId}/${job.id}`;
    let records = kept.get(jobKey);
    if (!records) {
      if (kept.size >= JOBS_KEPT) kept.clear();
      kept.set(jobKey, records = new Set());
    }
    const key = JSON.stringify([server, tool ?? null, kind, hash ?? null]);
    if (!records.has(key) && records.size < JOB_RECORDS) {
      records.add(key);
      t.store.events.append({ type: 'job.mcp_tool_refused', jobId: job.id, data: { server, kind, ...(tool ? { tool } : {}), ...(hash && kind === 'left_out' ? { hash } : {}), ...(repo ? { repo } : {}) } });
    }
    return reply.code(204).send();
  });
}
