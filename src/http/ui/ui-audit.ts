// The UI audit loop's settings and coverage (issue #3232 part 2, design.md "UI audit loop"): the loop on or off, the browser
// drivers an admin turned on, and each UI audit target; and each target's coverage, read from the UI graph. Kept in the
// database, never in a file; read fresh at each request, so a change applies with no restart. A target's login is named
// by its vault item only: no route takes or answers a secret here. Least role to change: admin. Part 3: an audit slice's
// report, sent by its runner (operator), folds its visits into the UI graph and keeps each UI finding as a pending Signal, once
// per finding key, so a finding sent again opens nothing new. Part 5: a target that names a deploy monitor has its deploy read first
// (`src/ui-audit/slices.ts`); a new deploy marks every UI state changed. Part 9: a person grants a target its login, after
// Access (`vault_grant#can_grant`, the key `ui-audit-login:<target>`) and never as a delegate approver; the grant covers where
// the login goes, so a save that changes that takes it back. The view says which targets hold a grant, never a secret.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { uiCoverageOf } from '../../domain/ui-audit-coverage.ts'; import { UI_OBSERVATION } from '../../domain/plugin-browser-drivers.ts';
import { findingCountsOf } from '../../domain/ui-audit-slice.ts';
import { recordSlice } from '../../ui-audit/slices.ts';
import { UI_AUDIT_CHECKS, UI_DRIVERS, parseUiAuditSettings, type UiAuditSettings } from '../../domain/ui-audit-settings.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';
import type { Access } from '../../authz/service.ts';
import { ACCESS_UNAVAILABLE } from '../../domain/access.ts';
import { loginGrantKey, loginGrantOf, loginRouteOf, loginScopeOf } from '../../domain/ui-audit-login.ts';
import { uiAuditUnder } from '../../domain/behavior-taxonomy.ts';
import type { ApiGrants } from './api-grants.ts';
import { approverOf, delegateOf } from './delegates.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

export const uiAuditBody = z.strictObject({
  on: z.boolean().optional(),
  drivers: z.strictObject({ puppeteer: z.boolean().optional(), selenium: z.boolean().optional() }).optional(),
  targets: z.array(z.record(z.string(), z.unknown())).max(50).optional(),
});

export const uiLoginGrantBody = z.strictObject({ target: z.string().min(1).max(40), action: z.enum(['grant', 'revoke']) });

const text = (max: number) => z.string().max(max);
const action = z.strictObject({ verb: z.enum(['follow', 'click', 'fill', 'select', 'submit']), selector: text(500) });
export const uiSliceBody = z.strictObject({
  target: z.string().min(1).max(40),
  visits: z.array(z.strictObject({
    observation: UI_OBSERVATION,
    allowedActions: z.number().int().min(0).max(10_000), from: text(2000).optional(), action: action.optional(),
  })).min(1).max(500),
});

const TARGET = `A target: \`name\` (1–40 lower-case letters, digits or \`-\`), \`baseUrl\` (http or https, no user, password, query or fragment; kept with no trailing slash), \`on\` (default \`true\`), \`everyMinutes\` (5–1440, default 60), \`budget\` (\`seconds\` 30–1800, default 300; \`steps\` 1–500, default 50; \`depth\` 1–20, default 6), \`checks\` (issue #3294 part 5: the UI check plugin instances each visit runs, by their names in the plugins config, at most 50, never \`advisor\`; default the bundled checks: ${UI_AUDIT_CHECKS.map((c) => `\`${c}\``).join(', ')}), \`driver\` (${UI_DRIVERS.map((d) => `\`${d}\``).join(', ')}; default \`playwright\`; another only while \`drivers\` turns it on), \`allow\` and \`deny\` (words of the safe-action guard, kept in lower case; the destructive words stay denied whatever \`allow\` says), \`allowOrigins\` (other origins a link may go to), \`slowMs\` (100–60000, default 3000), \`login\` (\`{ vaultItem, route }\` only: the vault secret of yours that holds its login, as JSON \`{ "username", "password" }\`, and the path of its login page, default \`/login\`; part 9: read for an audit slice only under a person's login grant) and \`deploy\` (\`{ monitor, target }\`: a monitor plugin instance and the target it reads; a new fingerprint of what it reads is a deploy, which marks every UI state changed) and \`server\` (part 6, where its browser runs: \`{ endpoint }\`, a browser server on Kubernetes the hopper reaches there; or \`{ template, command, endpoint }\`, a box of that approved template that the hopper starts for each audit slice, \`command\` its browser server, which listens at \`endpoint\` inside the box, on 127.0.0.1 with its port; with no \`server\`, no audit slice of the target runs) and \`advisors\` (issue #3293: the advisor plugin instances asked about each UI state its slices visit, by their names in the plugins config; absent, every advisor; \`[]\`, none).`;
const VIEW = `\`settings\`: \`on\` (the loop on or off), \`drivers\` (\`puppeteer\`, \`selenium\`: \`true\` turned on; Playwright is always on) and \`targets\`. ${TARGET} With no target, nothing runs. \`coverage\`: for each target, its UI states as a compact list — \`routes\` (by route, at most 500: \`route\`, \`depth\`, \`visits\`, \`lastVisitedAt\`, \`changed\`, \`title\`), \`more\` (the routes not listed), \`states\`, \`visited\`, \`changed\`, \`lastVisitedAt\` — and \`frontier\`, the routes of its next audit slice, best first; \`lastRun\` (part 6), its newest audit slice run: \`startedAt\`, \`endedAt\`, \`stopped\` (\`steps\`, \`time\`, \`frontier\`, \`driver\`, \`failed\`, \`stopped\`), \`visits\`, \`problem\`. \`logins\` (part 9): each target with a login, its \`vaultItem\` and \`route\`, and \`grant\` (\`by\`, \`at\`) while a person's login grant covers it as it is now.`;

export const UI_AUDIT_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/ui-audit', tag: 'Jobs', summary: 'The UI audit loop: its settings and each target\'s coverage', description: `Issue #3232 part 2. ${VIEW}`, returns: '`{ settings, coverage }`' },
  { method: 'post', path: '/ui/api/ui-audit/slices', tag: 'Jobs', summary: 'Keep an audit slice\'s report', description: 'Issue #3232 part 3: what the explorer saw on each visit of one audit slice of `target`, sent by its runner. `visits`, in the order made (1–500): `observation` (what the browser driver saw: `url`, `status`, `title`, `loadMs`, `elements`, `consoleErrors`, `failedRequests`, `overflowX`, `a11y`; no page text but the title), `allowedActions` (how many actions the safe-action guard allowed there), and `from` and `action` (the UI state it came from and the action it took there). Each visit updates its UI state and adds the routes its links name; a visit off the target\'s origin is skipped. Each UI finding of the target\'s checks is kept as a pending Signal (source type `ui-audit`), once per finding key: a finding sent again opens nothing new. Part 5: for a target that names a deploy monitor, its deploy is read first, and `deploy` says what was found (`first`, `same`, `changed`: every UI state marked changed before the visits, `unread`: nothing changed). Recorded as `ui_audit.slice_recorded`. 404 for a target the settings do not name.', role: 'operator', body: uiSliceBody, returns: '`{ visited, discovered, changed, skipped, findings, newFindings, deploy? }`', errors: [400, 404] },
  { method: 'post', path: '/ui/api/ui-audit/login-grants', tag: 'Jobs', summary: 'Grant or revoke a UI audit target\'s login', description: `Issue #3232 part 9. \`grant\`: the audit slices of \`target\` may read its login from the vault (\`login.vaultItem\`), and log in with it in their browser session. Access decides first (OpenFGA \`vault_grant#can_grant\`, the key \`ui-audit-login:<target>\`; 403, 503 when it cannot be asked), and a delegate approver is refused (403). The grant covers the vault secret, the login page, the target's URL, its driver and its browser server: a save that changes one of them takes it back, and a person grants it again. \`revoke\` takes it back (409: none). 404: no such target; 409: the target names no login. Recorded as \`ui_audit.login_granted\` and \`ui_audit.login_revoked\`. ${VIEW}`, role: 'admin', body: uiLoginGrantBody, returns: '`{ settings, coverage, logins }`', errors: [400, 403, 404, 409, 503] },
  { method: 'post', path: '/ui/api/ui-audit', tag: 'Jobs', summary: 'Set the UI audit loop\'s settings', description: `Issue #3232 part 2: the whole setting, defaults filled in. 400 for a field the hopper does not know, a value out of its range, a target named twice, or a driver that is off. Recorded as \`ui_audit.changed\`. It applies at the next audit slice, with no restart. A target removed keeps its UI graph. ${VIEW}`, role: 'admin', body: uiAuditBody, returns: '`{ settings, coverage }`', errors: [400] },
];

function view(t: TenantParts, settings: UiAuditSettings, now: Date): unknown {
  const grants = t.store.settings.getUiLoginGrants();
  const logins = settings.targets.flatMap((x) => {
    if (!x.login) return [];
    const g = loginGrantOf(x, grants);
    return [{ target: x.name, vaultItem: x.login.vaultItem, route: loginRouteOf(x), ...(g ? { grant: { by: g.by, at: g.at } } : {}) }];
  });
  return { settings, logins, coverage: settings.targets.map((x) => uiCoverageOf(x, t.store.uiGraph.states(x.name), now, findingCountsOf(x.name, t.store.signals.withPrefix(`ui-audit:${x.name}:`, 5000)), t.store.uiGraph.run(x.name))) };
}

export function registerUiAuditRoutes(app: FastifyInstance, o: {
  admin: Guard; operator: Guard; tenant: (req: FastifyRequest) => TenantParts; access: Pick<Access, 'decideVaultGrant'>; grants: Pick<ApiGrants, 'live'>;
}): void {
  app.get('/api/ui-audit', async (req) => {
    const t = o.tenant(req);
    return view(t, t.store.settings.getUiAuditSettings(), new Date());
  });
  app.post('/ui/api/ui-audit', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the UI audit loop');
    const parsed = parseUiAuditSettings(parseWith(uiAuditBody, req.body));
    if ('error' in parsed) throw new HttpError(400, parsed.error);
    const { settings } = parsed, t = o.tenant(req);
    t.store.tx(() => {
      t.store.settings.setUiAuditSettings(settings);
      t.store.events.append({ type: 'ui_audit.changed', data: {
        by: personOf(s), on: settings.on, targets: settings.targets.map((x) => x.name), off: settings.targets.filter((x) => !x.on).map((x) => x.name),
        drivers: UI_DRIVERS.filter((d) => d === 'playwright' || settings.drivers[d]),
      } });
    });
    return view(t, settings, new Date());
  });
  app.post('/ui/api/ui-audit/login-grants', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to grant a UI audit target its login');
    const b = parseWith(uiLoginGrantBody, req.body), t = o.tenant(req);
    const settings = t.store.settings.getUiAuditSettings();
    const target = settings.targets.find((x) => x.name === b.target);
    if (!target) throw new HttpError(404, `no UI audit target is named ${b.target}`);
    const scope = loginScopeOf(target);
    if (!target.login || scope === undefined) throw new HttpError(409, `UI audit target ${b.target} names no login`);
    const delegate = delegateOf(o.grants, s);
    const by = approverOf(delegate, s);
    const others = t.store.settings.getUiLoginGrants().filter((g) => g.target !== b.target);
    if (b.action === 'revoke') {
      if (!loginGrantOf(target, t.store.settings.getUiLoginGrants())) throw new HttpError(409, `UI audit target ${b.target} has no login grant`);
      t.store.tx(() => {
        t.store.settings.setUiLoginGrants(others);
        t.store.events.append({ type: 'ui_audit.login_revoked', data: { by, target: b.target } });
      });
      return view(t, settings, new Date());
    }
    if (delegate) throw new HttpError(403, 'a delegate approver gives no login grant to a UI audit target: a person grants it');
    const d = await o.access.decideVaultGrant(s.userId, { ownerId: s.userId, key: loginGrantKey(b.target) });
    if (!d.allowed && d.unavailable) throw new HttpError(503, `${ACCESS_UNAVAILABLE}: ${d.reason}`);
    if (!d.allowed) throw new HttpError(403, `granting the target its login is refused: ${d.reason}`);
    t.store.tx(() => {
      t.store.settings.setUiLoginGrants([...others, { target: b.target, scope, by, at: new Date().toISOString() }]);
      t.store.events.append({ type: 'ui_audit.login_granted', data: { by, target: b.target, vaultItem: target.login!.vaultItem } });
    });
    return view(t, settings, new Date());
  });
  app.post('/ui/api/ui-audit/slices', o.operator, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to send an audit slice');
    const body = parseWith(uiSliceBody, req.body), t = o.tenant(req);
    const target = uiAuditUnder(t.store.settings.getUiAuditSettings(), t.host.taxonomy()).targets.find((x) => x.name === body.target);
    if (!target) throw new HttpError(404, `no UI audit target is named ${body.target}`);
    return recordSlice({ store: t.store, engine: t.engine, watchMonitor: (name, x) => t.host.watchMonitor(name, x), askAdvisors: (subject, names) => t.host.askAdvisors(subject, names), inspectUiChecks: (visit, names) => t.host.inspectUiChecks(visit, names), log: (line) => req.log.warn(line) }, target, body.visits, personOf(s));
  });
}
