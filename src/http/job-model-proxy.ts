// The model proxy (issue #3108, design.md "Usage events"): a running job's harness calls its model provider through the
// hopper, by its own base URL setting, so the hopper reads each call's served model and tokens from the provider's answer.
// Off by default: an admin turns it on per harness (Settings → Usage events, `proxy`); the job is then given its URL
// (HOPPER_MODEL_PROXY_URL). It passes the harness's own sign-in on unchanged and keeps no key; it calls no model itself.
//
//   POST /job/model/<provider>/<path>   `x-hopper-job-token: <the job's proxy token>`, the harness's own sign-in and body:
//                    forwarded to the provider's API host (src/domain/model-proxy.ts) at `<path>`, and its answer streamed
//                    back as it comes, status, headers and body.
//
// 401 the token is no job's, or its job is not at work; 403 the proxy is off for the harness of the job's executor, the provider's host is not on
// the job's egress allowlist (recorded as `job.egress_denied`, as on the job's egress), or the sign-in is not an API key;
// 404 a provider it does not carry; 502 the provider did not answer. It keeps the call as a usage event of the job (source
// `proxy`), counts and identifiers only, and its agent-call record (issue #3319 part 3: caller `model-proxy`, the call's new
// input and the model's answer, scrubbed), and changes no job, question, webhook or setting.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { jobEgressAllows, jobEgressList } from '../domain/job-egress.ts';
import { isProxyProvider, JOB_MODEL_PATH, MODEL_PROXY_TOKEN_HEADER, PROXY_PROVIDERS, proxiedCall, signInProblem, type ProxyProvider } from '../domain/model-proxy.ts';
import type { Clock } from '../domain/ports.ts';
import type { JobStatus } from '../domain/types.ts';
import { ident, PROXY_EXECUTORS, usageEventSettingsOf } from '../domain/usage-events.ts';
import { keepProxiedCall } from '../engine/usage-receiver.ts';
import { jobCallScope, type AgentCallAnswer, type AgentCallAsk } from '../domain/agent-calls.ts';
import { MODEL_PROXY_SUBSYSTEM } from '../domain/job-calls.ts';
import { proxiedAnswer, proxiedPrompt } from '../domain/model-proxy-dialogue.ts';
import { parseProxyToken } from '../github-proxy/token.ts';
import type { Tenants } from './tenants.ts';

const AT_WORK: readonly JobStatus[] = ['running', 'waiting_answer', 'waiting_on'];
/** The largest request body the proxy takes: a turn's whole context, with its images. */
const BODY_LIMIT = 64 * 1024 * 1024;
/** How much of an answer the proxy holds to read its call; past it the answer still streams, and the call is not read. */
const READ_LIMIT = 16 * 1024 * 1024;
/** Headers that belong to one connection, never passed on; and the proxy's own. */
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host', 'content-length', 'accept-encoding', 'content-encoding', MODEL_PROXY_TOKEN_HEADER]);
/** How many denials the hopper keeps in memory to record each once; past it, it starts again. */
const DENIALS_KEPT = 10_000;

/** Where each provider's API is: its host by default; a test points it at a fake. */
export type ModelUpstream = (provider: ProxyProvider) => string;
const UPSTREAM: ModelUpstream = (p) => `https://${PROXY_PROVIDERS[p].host}`;

const passed = (headers: Record<string, string | string[] | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).flatMap(([k, v]) => (v === undefined || HOP.has(k) || k.startsWith('proxy-') ? [] : [[k, Array.isArray(v) ? v.join(', ') : v]])));

export function jobModelProxyRoutes(app: FastifyInstance, o: { tenants: Tenants; clock: Clock; upstream?: ModelUpstream }): void {
  const upstream = o.upstream ?? UPSTREAM;
  const denied = new Set<string>();
  void app.register(async (child) => {
    // The body goes on as the harness sent it: no parser reads it.
    child.removeAllContentTypeParsers();
    child.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: BODY_LIMIT }, (_req, body, done) => done(null, body));
    child.post(`${JOB_MODEL_PATH}/:provider/*`, { bodyLimit: BODY_LIMIT }, async (req: FastifyRequest, reply: FastifyReply) => {
      const say = (status: number, text: string) => reply.code(status).type('text/plain; charset=utf-8').header('cache-control', 'no-store').send(`no: ${text}\n`);
      const parts = parseProxyToken(String(req.headers[MODEL_PROXY_TOKEN_HEADER] ?? ''));
      const t = parts ? o.tenants.user(parts.userId) : undefined;
      const job = parts && t?.githubProxy.user.holds(parts) ? t.githubProxy.user.job(parts.jobId) : undefined;
      if (!t || !job) return say(401, `the token is not a job's of this hopper. A job sends its own HOPPER_TOKEN_FILE as ${MODEL_PROXY_TOKEN_HEADER}.`);
      if (!AT_WORK.includes(job.status)) return say(401, `job ${job.id} is ${job.status}, not at work: only a job at work calls its model through the hopper.`);
      const { provider, '*': rest } = req.params as { provider: string; '*': string };
      if (!isProxyProvider(provider)) return say(404, `the model proxy carries ${Object.keys(PROXY_PROVIDERS).join(' and ')} only, not ${provider}.`);
      const settings = usageEventSettingsOf(t.store.settings.getUsageEvents());
      const harness = PROXY_EXECUTORS[job.spec.executor];
      if (!harness || !settings.proxy.includes(harness)) return say(403, `the model proxy is off for the ${job.spec.executor} executor's jobs. An admin turns it on in Settings → Usage events.`);
      const url = new URL(`${upstream(provider).replace(/\/+$/, '')}/${rest}${req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''}`);
      const host = url.hostname.toLowerCase(), port = Number(url.port || (url.protocol === 'https:' ? 443 : 80)), repo = job.source?.repo;
      if (!jobEgressAllows(jobEgressList(t.store.settings.getJobEgress(), repo), host, port)) {
        const key = `${parts!.userId}/${job.id}/${host}:${port}`;
        if (!denied.has(key)) {
          if (denied.size >= DENIALS_KEPT) denied.clear();
          denied.add(key);
          t.store.events.append({ type: 'job.egress_denied', jobId: job.id, data: { host, port, ...(repo ? { repo } : {}), reason: 'not_listed' } });
        }
        return say(403, `${host}:${port} is not on the egress allowlist of job ${job.id}. A person approves it in Needs you (Settings → Job egress), for ${repo ?? 'every job'}; then try again.`);
      }
      const signIn = signInProblem(provider, req.headers);
      if (signIn) return say(403, `${signIn}. Sign the harness in with an API key, or an admin turns the model proxy off in Settings → Usage events.`);
      const body = Buffer.isBuffer(req.body) ? req.body : undefined;
      const requestedModel = modelOf(body);
      const start = o.clock.now(), abort = new AbortController();
      req.raw.on('close', () => { if (!reply.raw.writableFinished) abort.abort(); });
      // Its agent-call record (issue #3319 part 3): a `job` call of the job's agent, `started` before it is forwarded.
      const ask: AgentCallAsk = {
        class: 'job', caller: { subsystem: MODEL_PROXY_SUBSYSTEM, actor: { kind: 'agent', id: job.id } },
        callee: { harness, provider, ...(requestedModel ? { requestedModel } : {}) }, scope: jobCallScope(job), prompt: proxiedPrompt(body),
      };
      let unanswered: string | undefined;
      await t.agentCalls.record(ask, async (): Promise<AgentCallAnswer<undefined>> => {
        let answer: Response;
        try {
          answer = await fetch(url, { method: 'POST', headers: { ...passed(req.headers), 'accept-encoding': 'identity' }, ...(body ? { body: new Uint8Array(body) } : {}), signal: abort.signal, redirect: 'manual' });
        } catch (e) {
          unanswered = e instanceof Error ? e.message : String(e);
          return { value: undefined, outcome: abort.signal.aborted ? 'cancelled' : 'error', error: `${host}:${port} did not answer: ${unanswered}` };
        }
        reply.hijack();
        reply.raw.writeHead(answer.status, passed(Object.fromEntries(answer.headers)));
        const held: Buffer[] = [];
        let size = 0;
        try {
          for await (const chunk of answer.body ?? []) {
            const b = Buffer.from(chunk as Uint8Array);
            if (size <= READ_LIMIT) { held.push(b); size += b.length; }
            if (!reply.raw.write(b)) await new Promise((r) => reply.raw.once('drain', r));
          }
        } catch { /* the harness or the provider left: what came is read */ }
        reply.raw.end();
        const status = answer.ok ? {} : { outcome: 'error' as const, error: `${provider} answered ${answer.status}` };
        if (size > READ_LIMIT) return { value: undefined, ...status };
        const text = Buffer.concat(held).toString('utf8');
        const call = proxiedCall(provider, {
          status: answer.status, body: text, at: start.toISOString(), durationMs: o.clock.now().getTime() - start.getTime(),
          ...(answer.headers.get('request-id') ?? answer.headers.get('x-request-id') ? { requestId: answer.headers.get('request-id') ?? answer.headers.get('x-request-id')! } : {}),
          ...(requestedModel ? { requestedModel } : {}),
        });
        // opencode names its session on each request (2.4: x-opencode-session), the same id its print answer names.
        const session = ident(req.headers['x-opencode-session']);
        const kept = call ? keepProxiedCall({ store: t.store, clock: o.clock }, job, harness, session, call) : undefined;
        if (kept) t.engine.checkpoints.alert(job.id);
        return {
          value: undefined, ...status, turns: [{ index: 0, prompt: ask.prompt, parts: proxiedAnswer(provider, text) }],
          ...(call ? { callee: { model: call.model }, use: { input: call.input, output: call.output, cacheRead: call.cacheRead, cacheWrite: call.cacheWrite, ...(kept?.costUsd !== undefined ? { costUsd: kept.costUsd } : {}) } } : {}),
          ...(kept ? { usageEvents: [{ jobId: kept.jobId, session: kept.session, id: kept.id }] } : {}),
        };
      });
      if (unanswered !== undefined) return say(502, `${host}:${port} did not answer: ${unanswered}`);
    });
  });
}

/** The model a request body asks for: its `model`, when the body is JSON and names one as an identifier. */
function modelOf(body: Buffer | undefined): string | undefined {
  if (!body || body.length === 0) return undefined;
  try { return ident((JSON.parse(body.toString('utf8')) as { model?: unknown }).model); } catch { return undefined; }
}
