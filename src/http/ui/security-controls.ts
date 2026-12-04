// The security controls (issue #3176, design.md "Security controls"): tool-less fencing of untrusted text, MCP tool
// pinning, MCP registry verification, the A2A gateway, prompt and context filters and the policy hook, each the user's to
// turn on or off for all their work, an org, a repository or a machine. Kept in the database, never in a file; read at
// each use, so a change applies with no restart. Every control is off when never set. Least role to change: admin.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { SECURITY_CONTROLS, effectiveSecurityControls, normalSecurityControls, securityControlsCounts, type SecurityControl } from '../../domain/security-controls.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ORG = /^[A-Za-z0-9_.-]+$/;
const MACHINE = /^[A-Za-z0-9_.:@-]{1,128}$/;
const controlSet = z.strictObject(Object.fromEntries(SECURITY_CONTROLS.map((c) => [c, z.boolean().optional()])) as Record<SecurityControl, z.ZodOptional<z.ZodBoolean>>);
const scopes = (key: RegExp, what: string) => z.record(z.string().regex(key, what), controlSet).refine((r) => Object.keys(r).length <= 500, 'at most 500 of each scope').default({});
export const securityControlsBody = z.strictObject({
  all: controlSet.default({}),
  orgs: scopes(ORG, 'an org is the owner part of owner/name'),
  repos: scopes(REPO, 'a repository is owner/name'),
  machines: scopes(MACHINE, 'a machine is its machine id'),
});
const atQuery = z.strictObject({ repo: z.string().regex(REPO, 'a repository is owner/name').optional(), machine: z.string().regex(MACHINE, 'a machine is its machine id').optional() });

const VIEW = '`controls`: the setting — `all` (all the user\'s work), `orgs` (the owner part of `owner/name` → its controls), `repos` (`owner/name` → its controls) and `machines` (a machine id → its controls); each a set of controls, `true` on and `false` off, a control not named left to a wider scope: `fencing` (a tool-less step summarizes untrusted text before a privileged job reads it), `fencingRaw` (the job is also offered the raw text, only with `fencing`), `toolPinning` (an MCP tool whose schema or description no longer matches its pinned hash is refused), `mcpRegistry` (only an allowed, verified MCP server may be used), `a2aGateway` (peer-agent calls carry and check provenance tags), `promptFilters` (filters on untrusted intake and on changes to persistent instruction files) and `policyHook` (a Cedar or Dogwood policy decides permit or forbid at these gateways). `effective`: each control as it applies to the query\'s `repo` and `machine` — `on` and `from` (`machine`, `repo`, `org`, `all`, or `unset`: off, as no scope names it). Every control is off when never set.';

export const SECURITY_CONTROLS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/security-controls', tag: 'Vault', summary: 'The security controls', description: `Issue #3176: the security controls and, for the work the query names (\`repo\` \`owner/name\`, \`machine\` a machine id, both optional), the ones that apply. For each control the most specific scope that names it wins: the machine, then the repository, then its org, then all. ${VIEW}`, returns: '`{ controls, effective }`', errors: [400] },
  { method: 'post', path: '/ui/api/security-controls', tag: 'Vault', summary: 'Set the security controls', description: `Issue #3176: the whole setting; orgs and repositories kept in lowercase, a scope that names no control dropped. 400 for a control the hopper does not know or a scope name it cannot read. Recorded as \`security_controls.changed\`. It applies at the next use, with no restart. ${VIEW}`, role: 'admin', body: securityControlsBody, returns: '`{ controls, effective }`, `effective` for all the user\'s work', errors: [400] },
];

export function registerSecurityControlsRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
  app.get('/api/security-controls', async (req) => {
    const at = parseWith(atQuery, req.query ?? {});
    const controls = o.tenant(req).store.settings.getSecurityControls();
    return { controls, effective: effectiveSecurityControls(controls, at) };
  });
  app.post('/ui/api/security-controls', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the security controls');
    const t = o.tenant(req);
    const controls = normalSecurityControls(parseWith(securityControlsBody, req.body));
    t.store.tx(() => {
      t.store.settings.setSecurityControls(controls);
      t.store.events.append({ type: 'security_controls.changed', data: { by: personOf(s), ...securityControlsCounts(controls) } });
    });
    return { controls, effective: effectiveSecurityControls(controls, {}) };
  });
}
