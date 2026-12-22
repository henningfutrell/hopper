// The security controls (issue #3176, design.md "Security controls"): tool-less fencing of untrusted text, MCP tool
// pinning, MCP registry verification, the A2A gateway, prompt and context filters and the policy hook, each the user's to
// turn on or off for all their work, an org, a repository or a machine. Kept in the database, never in a file; read at
// each use, so a change applies with no restart. Every control is off when never set. Least role to change: admin.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { acceptMcpPins, mcpPinCandidates, type McpPinSeen } from '../../domain/mcp-pin-candidates.ts';
import { mcpEnvProblem } from '../../domain/mcp-env.ts';
import { MAX_MCP_HEALTH_MINUTES, mcpHealthSettingsOf } from '../../domain/mcp-health.ts';
import { MCP_PRESETS } from '../../domain/mcp-presets.ts';
import { MCP_SERVER_NAME, MCP_TOOL_PIN, allowedMcpServers, attachedMcpServers, mcpHeaderProblem, mcpRegistryCounts, normalMcpRegistry, unknownMcpServers, type McpRegistryAt, type McpRegistrySettings } from '../../domain/mcp-registry.ts';
import { VAULT_VALUE_MAX } from '../../domain/vault.ts';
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

// The MCP registry (part 7, design.md "MCP registry verification"): the servers, defined by the hopper, and the names each scope allows.
export const serverName = z.string().regex(MCP_SERVER_NAME, 'a server name is 1 to 64 letters, digits, _ or -');
const serverList = z.array(serverName).max(100);
const toolPins = z.record(z.string().min(1).max(128), z.string().regex(MCP_TOOL_PIN, 'a pin is a SHA-256, 64 lowercase hex digits')).refine((r) => Object.keys(r).length <= 500, 'at most 500 pins').optional();
// Issue #3456: given to each job whose scope allows it, with the `mcpRegistry` control off too.
const attach = z.boolean().optional();
// Issue #3456 part 2: a variable's plain value, or the vault secret (a shared one too) it holds, or that is in the file it names.
const vaultSecret = z.string().regex(/^(shared\/)?[A-Za-z][A-Za-z0-9_.-]{0,63}$/, 'a vault secret\'s name is a letter, then letters, digits, _, . or -');
export const mcpEnv = z.record(z.string().min(1).max(128), z.union([z.strictObject({ value: z.string().max(2000) }), z.strictObject({ secret: vaultSecret }), z.strictObject({ file: vaultSecret })])).refine((r) => Object.keys(r).length <= 50, 'at most 50 variables').optional();
const mcpServer = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('stdio'), command: z.string().min(1).max(500), args: z.array(z.string().max(2000)).max(50).default([]),
    // Part 8, "MCP tool pinning": a tool's name → the SHA-256 of its definition, read while `toolPinning` is on.
    pins: toolPins, env: mcpEnv, attach,
  }),
  // Part 13: pinned through the gateway. Part 15: `headers`, the names of the headers whose values are the hopper's secrets.
  z.strictObject({ type: z.literal('http'), url: z.url({ protocol: /^https?$/ }).max(2000), pins: toolPins, headers: z.array(z.string().max(64)).max(20).optional(), attach }),
  // Part 16: an SSE server is pinned through the gateway too. It takes no headers.
  z.strictObject({ type: z.literal('sse'), url: z.url({ protocol: /^https?$/ }).max(2000), pins: toolPins, attach }),
]);
const lists = (key: RegExp, what: string) => z.record(z.string().regex(key, what), serverList).refine((r) => Object.keys(r).length <= 500, 'at most 500 of each scope').default({});
export const mcpRegistryBody = z.strictObject({
  servers: z.record(serverName, mcpServer).refine((r) => Object.keys(r).length <= 100, 'at most 100 servers').default({}),
  all: serverList.optional(),
  orgs: lists(ORG, 'an org is the owner part of owner/name'),
  repos: lists(REPO, 'a repository is owner/name'),
  machines: lists(MACHINE, 'a machine is its machine id'),
});
export const mcpSecretBody = z.discriminatedUnion('action', [
  z.strictObject({ server: serverName, header: z.string().min(1).max(64), action: z.literal('set'), value: z.string().trim().min(1).max(VAULT_VALUE_MAX) }),
  z.strictObject({ server: serverName, header: z.string().min(1).max(64), action: z.literal('remove') }),
]);
// Part 17, "Pins on first use": the tools to accept (absent: every candidate with one hash).
export const mcpPinsBody = z.strictObject({ server: serverName, tools: z.array(z.string().min(1).max(128)).min(1).max(500).optional() });
// Issue #3456 part 3: the servers' checks — a check now, of one server or of all, and the knobs; one left out keeps its value.
export const mcpCheckBody = z.strictObject({ server: serverName.optional() });
export const mcpHealthBody = z.strictObject({ everyMinutes: z.number().int().min(0).max(MAX_MCP_HEALTH_MINUTES).optional(), onFailing: z.enum(['leave-out', 'fail-job']).optional() })
  .refine((b) => b.everyMinutes !== undefined || b.onFailing !== undefined, { message: 'name everyMinutes or onFailing' });
/** How many of the newest pin gateway records the candidates are read from. */
const SEEN_READ = 5000;
const CANDIDATES = '`candidates`: each tool of a registry server that has no pin and that a job\'s pin gateway left out (`job.mcp_tool_refused`, `left_out`), by server then tool — `{ server, tool, hashes }`, each hash with `jobs` (how many jobs saw it) and `firstAt`, oldest first. Read from the newest 5000 records. A tool with more than one hash is in conflict.';
const HEALTH = '`settings`: `everyMinutes`, how often a server is checked (default 15; 0: only on demand), and `onFailing`, what an attached server that fails does to a job that starts: `leave-out` (default) or `fail-job`. `checks`: each server\'s last check, `{ server, machine?, state, why?, tools?, at, since }` — a stdio server has one for each online machine its jobs can run on (`machine`), a remote server one, made by the hopper; `state`: `reachable` (`tools`, the names it listed), `failing` or `unchecked` (the check could not say), with `why`. Kept in memory: none after a restart until the next check.';
const REFRESHES = '`refreshes` (part 4): each index refresh — `server`, `repo`, `on`, `template`, `command`, `scip`, `env`, `timeoutSeconds`, `grant` —, `waits` (why it cannot run now), `landing` (the landing branch\'s newest commit as last read, or the `problem`), `indexed` (the commit of its newest run that succeeded), `stale` (the landing branch is at another commit) and `lastRun`. `POST /ui/api/mcp-registry/refresh` changes them.';
const SECRETS = '`secrets`: each Streamable HTTP server that names `headers` → each header → `{ set, setBy?, setAt?, last4? }`, never a value; `problem`: why no secret can be kept now (no master key).';
const REGISTRY = '`registry`: `servers` (a name → its definition: `{ type: "stdio", command, args, env, pins }`, a command the job\'s machine runs — `env`, optional (issue #3456 part 2), a variable\'s name → `{ value }`, a plain value every viewer reads, `{ secret }`, the vault secret it holds, or `{ file }`, the vault secret in a file whose path it holds; the values reach the server process only, and a server with a `secret` or `file` runs only on a box of a sandbox template that gives them, after the job\'s vault grant —, `pins`, optional, each tool\'s name → the SHA-256 of its definition, for `toolPinning` —, or `{ type: "http", url, pins, headers }`, a remote server over Streamable HTTP — `headers`, optional, the names of the headers it needs, each value a secret set with `POST /ui/api/mcp-registry/secrets`; a job reaches such a server only through the hopper\'s relay, `/job/mcp/<server>`, which adds them —, or `{ type: "sse", url, pins }`, one over the legacy SSE transport, with no headers; no secret in a definition), and the names each scope allows — `all` (all the user\'s work; absent: no list), `orgs`, `repos` and `machines`, as for the security controls. `allowed`: the servers the query\'s `repo` and `machine` may use — the list of the most specific scope that names one: the machine, then the repository, then its org, then all — and `from` (`unset`: no scope names a list, so no server). `attached` (issue #3456): of those, the servers whose definition has `attach: true`, given to the work\'s jobs with the `mcpRegistry` security control off too, beside the servers the agent has already; the job records what its agent got (`job.mcp_servers_attached`). `presets`: ready definitions (`id`, `label`, the server\'s `name`, `server`), SpannerCG\'s on Cloud Spanner and on Spanner Omni; an empty value is to fill in. While the control is on for the work, the job\'s agent starts with these servers\' definitions as its only MCP config, and no server of the repository, the machine or the instance\'s arguments. While `toolPinning` is on too, each server runs behind the pin gateway, which leaves out a tool whose hash is not its pin and refuses its calls (an SSE server too, issue #3176 part 16).';

export const SECURITY_CONTROLS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/security-controls', tag: 'Vault', summary: 'The security controls', description: `Issue #3176: the security controls and, for the work the query names (\`repo\` \`owner/name\`, \`machine\` a machine id, both optional), the ones that apply. For each control the most specific scope that names it wins: the machine, then the repository, then its org, then all. ${VIEW}`, returns: '`{ controls, effective }`', errors: [400] },
  { method: 'post', path: '/ui/api/security-controls', tag: 'Vault', summary: 'Set the security controls', description: `Issue #3176: the whole setting; orgs and repositories kept in lowercase, a scope that names no control dropped. 400 for a control the hopper does not know or a scope name it cannot read. Recorded as \`security_controls.changed\`. It applies at the next use, with no restart. ${VIEW}`, role: 'admin', body: securityControlsBody, returns: '`{ controls, effective }`, `effective` for all the user\'s work', errors: [400] },
  { method: 'get', path: '/api/mcp-registry', tag: 'Vault', summary: 'The MCP registry', description: `Issue #3176 part 7: the MCP servers the user's admin allows, and, for the work the query names (\`repo\` \`owner/name\`, \`machine\` a machine id, both optional), the ones it may use. ${REGISTRY} \`health\` (issue #3456 part 3): ${HEALTH} ${REFRESHES}`, returns: '`{ registry, allowed: { servers, from }, attached, presets, health, refreshes, secrets, problem? }`', errors: [400] },
  { method: 'post', path: '/ui/api/mcp-registry', tag: 'Vault', summary: 'Set the MCP registry', description: `Issue #3176 part 7: the whole registry; orgs and repositories kept in lowercase, each list sorted. 400 for a server definition the hopper cannot read, a list that names a server the registry does not define, or a scope name it cannot read. 400 for a header the relay sets itself (\`host\`, \`content-type\`, \`accept\`, \`mcp-session-id\`, \`mcp-protocol-version\`, a hop-by-hop header and the like) or that is not a plain name. 400 for a variable that is not a plain name, starts with \`HOPPER_\`, or has an empty value. A header taken out drops its secret. Recorded as \`mcp_registry.changed\`. It applies at the next start of a job, with no restart. ${REGISTRY} ${SECRETS}`, role: 'admin', body: mcpRegistryBody, returns: '`{ registry, allowed, attached, presets, secrets, problem? }`, `allowed` and `attached` for all the user\'s work', errors: [400] },
  { method: 'post', path: '/ui/api/mcp-registry/secrets', tag: 'Vault', summary: 'Set or remove an MCP server\'s secret', description: `Issue #3176 part 15: \`set\` keeps \`value\`, the value of the header \`header\` of the registry's Streamable HTTP server \`server\`, sealed in the user's vault as a system secret (\`mcp-header.<server>.<header>\`), in place of any kept; \`remove\` drops it. Never answered: the hopper opens it only at its relay (\`/job/mcp/<server>\`) and adds it to a job's call, so no job holds it. 404: the registry has no such server, or it names no such header. 503: no master key. ${SECRETS}`, role: 'admin', body: mcpSecretBody, returns: '`{ secrets, problem? }`', errors: [400, 404, 503] },
  { method: 'get', path: '/api/mcp-registry/pin-candidates', tag: 'Vault', summary: 'The MCP pin candidates', description: `Issue #3176 part 17: pins on first use. ${CANDIDATES} Accept them with \`POST /ui/api/mcp-registry/pins\`.`, returns: '`{ candidates }`' },
  { method: 'post', path: '/ui/api/mcp-registry/pins', tag: 'Vault', summary: 'Accept MCP pin candidates', description: `Issue #3176 part 17: pins on first use. The hashes jobs saw for tools of \`server\` with no pin become those tools' pins in the MCP registry: the \`tools\` named, else every candidate with one hash. The other pins stay. 404: the registry has no such server, or a tool named is no candidate. 409: a tool named was seen with more than one hash (save the pin you trust with \`POST /ui/api/mcp-registry\`), there is nothing to accept, or the server would have more than 500 pins. Recorded as \`mcp_registry.pins_accepted\`. A job never sets a pin. ${CANDIDATES}`, role: 'admin', body: mcpPinsBody, returns: '`{ accepted, registry, candidates }`', errors: [400, 404, 409] },
  { method: 'post', path: '/ui/api/mcp-registry/check', tag: 'Vault', summary: 'Check the MCP servers now', description: `Issue #3456 part 3: contacts \`server\`, or every server of the registry when it is absent, and lists its tools. A remote server is contacted by the hopper with its header secrets. A stdio server is started on each online machine its jobs can run on, in a job's sandbox, and stopped; one that needs a vault secret is not started: only its command and Node.js are looked at. Answers when each check ended. 404: the registry has no such server. A box action: it runs a command on a machine. \`mcp_server.failing\` and \`mcp_server.recovered\` record a change. ${HEALTH}`, role: 'admin', body: mcpCheckBody, returns: '`{ settings, checks }`', errors: [400, 404] },
  { method: 'post', path: '/ui/api/mcp-registry/health', tag: 'Vault', summary: 'Change the MCP server checks', description: `Issue #3456 part 3: \`everyMinutes\` (0 to ${MAX_MCP_HEALTH_MINUTES}) or \`onFailing\`; one left out keeps its value. Applies within a minute, with no restart. Recorded as \`mcp_health.settings_changed\`. ${HEALTH}`, role: 'admin', body: mcpHealthBody, returns: '`{ settings, checks }`', errors: [400] },
];

/** The pin candidates (part 17), from the pin gateway's records of a tool with no pin. */
function candidatesOf(t: TenantParts, registry: McpRegistrySettings) {
  const seen: McpPinSeen[] = t.store.events.recent(SEEN_READ, ['job.mcp_tool_refused']).flatMap((e) => {
    const d = e.data as { server?: unknown; kind?: unknown; tool?: unknown; hash?: unknown };
    return d.kind === 'left_out' && typeof d.server === 'string' && typeof d.tool === 'string' && typeof d.hash === 'string' ? [{ server: d.server, tool: d.tool, hash: d.hash, jobId: e.jobId, at: e.at }] : [];
  });
  return mcpPinCandidates(registry, seen);
}

/** The registry as a person or an agent reads it, for the work at `at`. */
const registryView = (t: TenantParts, registry: McpRegistrySettings, at: McpRegistryAt) =>
  ({ registry, allowed: allowedMcpServers(registry, at), attached: attachedMcpServers(registry, at), presets: MCP_PRESETS, health: t.mcpHealth.view(), refreshes: t.indexRefreshes.view(), ...t.mcpSecrets.view(registry) });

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
  app.get('/api/mcp-registry', async (req) => {
    const at = parseWith(atQuery, req.query ?? {});
    const t = o.tenant(req), registry = t.store.settings.getMcpRegistry();
    return registryView(t, registry, at);
  });
  app.post('/ui/api/mcp-registry', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the MCP registry');
    const t = o.tenant(req);
    const registry = normalMcpRegistry(parseWith(mcpRegistryBody, req.body));
    const unknown = unknownMcpServers(registry);
    if (unknown.length > 0) throw new HttpError(400, `a list names a server the registry does not define: ${unknown.join(', ')}`);
    const problem = Object.entries(registry.servers).map(([n, v]) => [n, v.type === 'http' ? mcpHeaderProblem(v.headers ?? []) : v.type === 'stdio' ? mcpEnvProblem(v.env ?? {}) : undefined]).find(([, p]) => p);
    if (problem) throw new HttpError(400, `server ${problem[0]}: ${problem[1]}`);
    t.store.tx(() => {
      t.store.settings.setMcpRegistry(registry);
      t.store.events.append({ type: 'mcp_registry.changed', data: { by: personOf(s), ...mcpRegistryCounts(registry) } });
    });
    t.mcpSecrets.prune(registry, personOf(s));
    return registryView(t, registry, {});
  });
  app.get('/api/mcp-registry/pin-candidates', async (req) => {
    const t = o.tenant(req);
    return { candidates: candidatesOf(t, t.store.settings.getMcpRegistry()) };
  });
  app.post('/ui/api/mcp-registry/pins', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to accept MCP pins');
    const t = o.tenant(req);
    const { server, tools } = parseWith(mcpPinsBody, req.body);
    const r = t.store.tx(() => {
      const got = acceptMcpPins(t.store.settings.getMcpRegistry(), candidatesOf(t, t.store.settings.getMcpRegistry()), server, tools);
      if ('refused' in got) return got;
      t.store.settings.setMcpRegistry(got.registry);
      t.store.events.append({ type: 'mcp_registry.pins_accepted', data: { by: personOf(s), server, tools: got.accepted } });
      return got;
    });
    if ('refused' in r) throw new HttpError(r.refused, r.error);
    return { accepted: r.accepted, registry: r.registry, candidates: candidatesOf(t, r.registry) };
  });
  app.post('/ui/api/mcp-registry/secrets', o.admin, async (req, reply) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change an MCP server\'s secret');
    reply.header('cache-control', 'no-store');
    const t = o.tenant(req), registry: McpRegistrySettings = t.store.settings.getMcpRegistry();
    const { server, header, ...change } = parseWith(mcpSecretBody, req.body);
    const r = t.mcpSecrets.change(registry, server, header, change, personOf(s));
    if ('refused' in r) throw new HttpError(r.refused, r.error);
    return t.mcpSecrets.view(registry);
  });
  app.post('/ui/api/mcp-registry/check', o.admin, async (req) => {
    const t = o.tenant(req), { server } = parseWith(mcpCheckBody, req.body);
    if (server !== undefined && !Object.hasOwn(t.store.settings.getMcpRegistry().servers, server)) throw new HttpError(404, `the MCP registry has no server ${server}`);
    return t.mcpHealth.check(server);
  });
  app.post('/ui/api/mcp-registry/health', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the MCP server checks');
    const t = o.tenant(req), patch = parseWith(mcpHealthBody, req.body);
    t.store.tx(() => {
      const from = mcpHealthSettingsOf(t.store.settings.getMcpHealth()), to = { everyMinutes: patch.everyMinutes ?? from.everyMinutes, onFailing: patch.onFailing ?? from.onFailing };
      if (to.everyMinutes === from.everyMinutes && to.onFailing === from.onFailing) return;
      t.store.settings.setMcpHealth(to);
      t.store.events.append({ type: 'mcp_health.settings_changed', data: { from, to, by: personOf(s) } });
    });
    return t.mcpHealth.view();
  });
}
