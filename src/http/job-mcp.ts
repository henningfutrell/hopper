// The MCP relay (issue #3176 part 15, design.md "MCP server secrets"): a running job's agent reaches a Streamable HTTP server
// of the user's MCP registry that needs secrets (headers) through the hopper, which adds them. The job never holds one: its
// MCP config names this route and the job's proxy token only (src/domain/mcp-registry.ts `jobMcpConfig`).
//
//   POST|GET|DELETE /job/mcp/<server>   `x-hopper-job-token: <the job's proxy token>`; MCP's own headers (`accept`,
//                    `content-type`, `mcp-session-id`, `mcp-protocol-version`, `last-event-id`) and body: sent to the
//                    server's URL with its secrets, and its answer streamed back — status, `content-type`,
//                    `mcp-session-id` and body. No other header goes either way, and no redirect is followed.
//
// 401 the token is no job's, or its job is not at work; 409 the `mcpRegistry` security control is off for the job's work and
// the server is not attached to jobs (`attach`, issue #3456);
// 403 the registry does not allow the server for the job's work, or it is no server with secrets, or, while the `policyHook`
// security control is on for the job's work (issue #3176 part 19), the policy plugins forbid the call; 503 a secret is not set or
// cannot be opened; 502 the server did not answer, or redirected. It changes no job, question, webhook or setting; the vault
// records the read of each secret (`vault.secret_read`, at most hourly for one secret).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { JOB_MCP_PATH, MCP_RELAY_TOKEN_HEADER, MCP_SERVER_NAME, mayUseMcpServer } from '../domain/mcp-registry.ts';
import { mcpCallContext } from '../domain/plugin-policies.ts';
import { securityControlOnForWork } from '../domain/security-controls.ts';
import type { JobStatus } from '../domain/types.ts';
import { parseProxyToken } from '../github-proxy/token.ts';
import { jobEntity, policyRefusal } from './job-policy.ts';
import type { Tenants } from './tenants.ts';

const AT_WORK: readonly JobStatus[] = ['running', 'waiting_answer', 'waiting_on'];
/** The largest message the relay takes from an agent. */
const BODY_LIMIT = 4 * 1024 * 1024;
/** The agent's headers the relay sends on: MCP's own. */
const SENT = ['accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id'];
/** The server's headers the relay answers with. */
const ANSWERED = ['content-type', 'mcp-session-id', 'cache-control'];

export function jobMcpRoutes(app: FastifyInstance, o: { tenants: Tenants }): void {
  void app.register(async (child) => {
    // The body goes on as the agent sent it: no parser reads it.
    child.removeAllContentTypeParsers();
    child.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: BODY_LIMIT }, (_req, body, done) => done(null, body));
    const relay = async (req: FastifyRequest, reply: FastifyReply) => {
      const say = (status: number, text: string) => reply.code(status).type('text/plain; charset=utf-8').header('cache-control', 'no-store').send(`no: ${text}\n`);
      const parts = parseProxyToken(String(req.headers[MCP_RELAY_TOKEN_HEADER] ?? ''));
      const t = parts ? o.tenants.user(parts.userId) : undefined;
      const job = parts && t?.githubProxy.user.holds(parts) ? t.githubProxy.user.job(parts.jobId) : undefined;
      if (!t || !job) return say(401, `the token is not a job's of this hopper. A job sends its own HOPPER_TOKEN_FILE as ${MCP_RELAY_TOKEN_HEADER}.`);
      if (!AT_WORK.includes(job.status)) return say(401, `job ${job.id} is ${job.status}, not at work: only a job at work reaches an MCP server through the hopper.`);
      const { server } = req.params as { server: string };
      const at = { repo: job.source?.repo, machine: job.laneId?.split('/lane-')[0] };
      const registry = t.store.settings.getMcpRegistry();
      const def = MCP_SERVER_NAME.test(server) && Object.hasOwn(registry.servers, server) ? registry.servers[server] : undefined;
      if (!def?.attach && !securityControlOnForWork(t.store.settings.getSecurityControls(), 'mcpRegistry', at)) return say(409, `the MCP registry is off for job ${job.id}: its agent reaches its MCP servers itself.`);
      if (!def || def.type !== 'http' || !def.headers?.length || !mayUseMcpServer(registry, server, at)) return say(403, `the MCP registry gives job ${job.id} no server ${server} with secrets.`);
      const body = Buffer.isBuffer(req.body) && req.body.length > 0 ? new Uint8Array(req.body) : undefined;
      if (securityControlOnForWork(t.store.settings.getSecurityControls(), 'policyHook', at)) {
        const forbidden = await policyRefusal(t, job.id, { point: 'mcp-relay', principal: jobEntity(t, job), action: 'mcp.call', resource: { type: 'McpServer', id: server }, context: mcpCallContext(req.method, body) });
        if (forbidden) return say(403, forbidden);
      }
      const secrets = t.mcpSecrets.headers(registry, server);
      if ('missing' in secrets) return say(503, `the secret of header ${secrets.missing} of server ${server}: ${secrets.why}. An admin sets it in the MCP registry.`);
      const headers: Record<string, string> = {};
      for (const h of SENT) { const v = req.headers[h]; if (typeof v === 'string') headers[h] = v; }
      const abort = new AbortController();
      req.raw.on('close', () => { if (!reply.raw.writableFinished) abort.abort(); });
      let answer: Response;
      try {
        answer = await fetch(def.url, { method: req.method, headers: { ...headers, ...secrets.headers, 'accept-encoding': 'identity' }, ...(body && req.method === 'POST' ? { body } : {}), signal: abort.signal, redirect: 'manual' });
      } catch (e) {
        return say(502, `server ${server} did not answer: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (answer.status >= 300 && answer.status < 400) {
        await answer.body?.cancel();
        return say(502, `server ${server} answered a redirect (${answer.status}): the relay follows none.`);
      }
      reply.hijack();
      const out: Record<string, string> = {};
      for (const h of ANSWERED) { const v = answer.headers.get(h); if (v !== null) out[h] = v; }
      reply.raw.writeHead(answer.status, out);
      try {
        for await (const chunk of answer.body ?? []) if (!reply.raw.write(chunk as Uint8Array)) await new Promise((r) => reply.raw.once('drain', r));
      } catch { /* the agent or the server left */ }
      reply.raw.end();
    };
    child.route({ method: ['POST', 'GET', 'DELETE'], url: `${JOB_MCP_PATH}/:server`, bodyLimit: BODY_LIMIT, handler: relay });
  });
}
