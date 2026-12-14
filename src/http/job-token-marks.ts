// The key history of a job's proxy token (issue #3407 part 3, design.md "The key history"): each request a job makes on a
// `/job/*` route with its proxy token is one entry of the key `jp-<job id>`, under the job's user — the route, its target,
// the status, a refusal with its reason (a job not at work, a token a lost-machine move replaced), and where it came from.
// The token comes as `Authorization: Bearer`, as git's password (`Authorization: Basic`) or in `x-hopper-job-token` (the
// model proxy, the MCP relay). Only a token the hopper made for one of the user's jobs is recorded (`ProxyUser.made`): a
// forged one names no key, so nobody can write into another user's history. An upgrade (the relay, the egress) is
// recorded by its door with `jobTokenMarkOf`, as Fastify's hooks never see it.
import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { jobProxyKeyId } from '../domain/credential-uses.ts';
import { MODEL_PROXY_TOKEN_HEADER } from '../domain/model-proxy.ts';
import { parseProxyToken } from '../github-proxy/token.ts';
import { markCredential, type CredentialMark } from './credential-uses.ts';
import type { Tenants } from './tenants.ts';

const BEARER = /^Bearer\s+(\S+)\s*$/i;
const BASIC = /^Basic\s+(\S+)\s*$/i;

const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] ?? '' : v ?? '');

/** The proxy token a job's request carries, as any `/job/*` route reads it; undefined: none. */
export function jobProxyTokenIn(headers: IncomingHttpHeaders): string | undefined {
  const authorization = one(headers.authorization);
  const bearer = BEARER.exec(authorization)?.[1];
  if (bearer !== undefined) return bearer;
  const basic = BASIC.exec(authorization)?.[1];
  if (basic !== undefined) return Buffer.from(basic, 'base64').toString('utf8').split(':').slice(1).join(':').trim() || undefined;
  return one(headers[MODEL_PROXY_TOKEN_HEADER]) || undefined;
}

/** The key history's mark of a request that carries a job's proxy token the hopper made; undefined: none, or a forged one. */
export function jobTokenMarkOf(tenants: Pick<Tenants, 'user'>, headers: IncomingHttpHeaders): CredentialMark | undefined {
  const token = jobProxyTokenIn(headers);
  const parts = token === undefined ? undefined : parseProxyToken(token);
  if (!parts || tenants.user(parts.userId)?.githubProxy.user.made?.(parts) !== true) return undefined;
  return { tokenId: jobProxyKeyId(parts.jobId), userId: parts.userId, label: `job ${parts.jobId}` };
}

/** Each `/job/*` request with a job's proxy token is marked: the recorder writes its entry once it is answered. */
export function installJobTokenMarks(app: FastifyInstance, o: { tenants: Pick<Tenants, 'user'> }): void {
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/job/')) return;
    const m = jobTokenMarkOf(o.tenants, req.headers);
    if (m) markCredential(req, m);
  });
}
