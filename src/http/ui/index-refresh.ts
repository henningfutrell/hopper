// The index refreshes (issue #3456 part 4, design.md "Shared tools attached to jobs"): an admin saves, removes, grants the
// vault to and runs now the refresh of a shared index an MCP server answers from; `hopper mcp refresh` posts here. A box
// action: it runs a command. The grant is decided by Access as a step schedule's is (OpenFGA `vault_grant#can_grant`, the key
// `refresh:<server>:<owner/name>`), and a delegate approver may not give one.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Access } from '../../authz/service.ts';
import { ACCESS_UNAVAILABLE } from '../../domain/access.ts';
import { indexRefreshKey } from '../../domain/index-refresh.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import type { ApiGrants } from './api-grants.ts';
import { approverOf, delegateOf } from './delegates.ts';
import { mcpEnv, serverName } from './security-controls.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };
const of = { server: serverName, repo: z.string().max(200) };

export const indexRefreshBody = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('save'), ...of, on: z.boolean().optional(), template: z.string().max(200).optional(), command: z.string().max(4000).optional(),
    scip: z.array(z.string().max(500)).max(20).optional(), env: mcpEnv, timeoutSeconds: z.number().int().optional(),
  }),
  z.strictObject({ action: z.literal('remove'), ...of }),
  z.strictObject({ action: z.literal('grant'), ...of }),
  z.strictObject({ action: z.literal('revoke'), ...of }),
  z.strictObject({ action: z.literal('run'), ...of }),
]);

export const INDEX_REFRESH_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/mcp-registry/refresh', tag: 'Vault', summary: 'An index refresh\'s runs', description: 'Issue #3456 part 4: the refresh of the shared index `server` answers from, for the repository `repo` (`owner/name`), and its newest 30 runs, newest first: commit, start, end, outcome, exit code, problem, and the output, each vault secret masked. `GET /api/mcp-registry` lists every refresh in `refreshes`. 404: no such refresh. `hopper mcp refresh runs` reads it.', returns: '`IndexRefreshRunsView`', errors: [400, 404] },
  { method: 'post', path: '/ui/api/mcp-registry/refresh', tag: 'Vault', summary: 'Save, remove, grant or run an index refresh', description: 'Issue #3456 part 4. `save` (`server`, a server of the MCP registry, `repo` `owner/name`, and any of `on`, `template`, `command`, `scip`, `env`, `timeoutSeconds`; one left out keeps its value): while `on` (the default), the hopper runs `command` (default for SpannerCG: `spannercg sync`) once for each new commit on the repository\'s landing branch, on a fresh checkout of that commit, in a new sandbox of `template`. `scip`: paths in the checkout, each added as `--scip <path>`. `env`: the command\'s variables, as a stdio server\'s; default the server\'s plain values. A secret it names is the user\'s own, given by the template, and never one that jobs get by it. `timeoutSeconds`: default 1800. A save that changes the template, the command, `scip` or `env` takes the vault grant back (`index_refresh.saved`). `grant` gives its runs those vault secrets (`index_refresh.granted`); Access decides first (OpenFGA `vault_grant#can_grant`, the key `refresh:<server>:<owner/name>`; 403, 503 when it cannot be asked), and a delegate approver is refused (403). `revoke` takes it back. `run` runs it now on the landing branch\'s newest commit (409 while a run has not ended or it cannot run, with why; 502 when the branch cannot be read; 503 with no container runtime). `remove` drops it and its runs (409 while one runs), and leaves the index. 404: no such refresh or server. A box action. `hopper mcp refresh` posts here.', role: 'admin', body: indexRefreshBody, returns: '`{ refresh: IndexRefreshView }`, `{ run: ScheduledRun }` for `run`, `{ removed: true }` for `remove`', errors: [400, 403, 404, 409, 502, 503] },
];

export function registerIndexRefreshRoutes(app: FastifyInstance, o: {
  admin: Guard; tenant: (req: FastifyRequest) => TenantParts; access: Pick<Access, 'decideVaultGrant'>; grants: Pick<ApiGrants, 'live'>;
}): void {
  app.get('/api/mcp-registry/refresh', async (req) => {
    const { server, repo } = parseWith(z.object(of), req.query ?? {});
    const v = o.tenant(req).indexRefreshes.runs(server, repo);
    if (!v) throw new HttpError(404, `no index refresh of ${server} for ${repo}`);
    return v;
  });
  app.post('/ui/api/mcp-registry/refresh', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change an index refresh');
    const { action, ...b } = parseWith(indexRefreshBody, req.body), { server, repo } = b;
    const refreshes = o.tenant(req).indexRefreshes, delegate = delegateOf(o.grants, s), by = approverOf(delegate, s);
    const answer = <T extends object>(r: T | { status: number; no: string }): T => {
      if ('no' in r) throw new HttpError(r.status, r.no);
      return r as T;
    };
    if (action === 'save') return answer(refreshes.save(b, by));
    if (action === 'run') return answer(await refreshes.runNow(server, repo, by));
    if (action === 'revoke') return answer(refreshes.revoke(server, repo, by));
    if (action === 'remove') {
      const r = refreshes.remove(server, repo, by);
      if (r !== true) throw new HttpError(r.status, r.no);
      return { removed: true };
    }
    if (delegate) throw new HttpError(403, 'a delegate approver gives no vault grant to an index refresh: a person grants it');
    const d = await o.access.decideVaultGrant(s.userId, { ownerId: s.userId, key: indexRefreshKey(server, repo) });
    if (!d.allowed && d.unavailable) throw new HttpError(503, `${ACCESS_UNAVAILABLE}: ${d.reason}`);
    if (!d.allowed) throw new HttpError(403, `granting the index refresh the vault is refused: ${d.reason}`);
    return answer(refreshes.grant(server, repo, by));
  });
}
