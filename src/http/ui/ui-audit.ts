// The UI audit loop's settings and coverage (issue #3232 part 2, design.md "UI audit loop"): the loop on or off, the browser
// drivers an admin turned on, and each UI audit target; and each target's coverage, read from the UI graph. Kept in the
// database, never in a file; read fresh at each request, so a change applies with no restart. A target's login is named
// by its vault item only: no route takes or answers a secret here. Least role to change: admin.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { uiCoverageOf } from '../../domain/ui-audit-coverage.ts';
import { UI_AUDIT_CHECKS, UI_DRIVERS, parseUiAuditSettings, type UiAuditSettings } from '../../domain/ui-audit-settings.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

export const uiAuditBody = z.strictObject({
  on: z.boolean().optional(),
  drivers: z.strictObject({ puppeteer: z.boolean().optional(), selenium: z.boolean().optional() }).optional(),
  targets: z.array(z.record(z.string(), z.unknown())).max(50).optional(),
});

const TARGET = `A target: \`name\` (1–40 lower-case letters, digits or \`-\`), \`baseUrl\` (http or https, no user, password, query or fragment; kept with no trailing slash), \`on\` (default \`true\`), \`everyMinutes\` (5–1440, default 60), \`budget\` (\`seconds\` 30–1800, default 300; \`steps\` 1–500, default 50; \`depth\` 1–20, default 6), \`checks\` (default all: ${UI_AUDIT_CHECKS.map((c) => `\`${c}\``).join(', ')}), \`driver\` (${UI_DRIVERS.map((d) => `\`${d}\``).join(', ')}; default \`playwright\`; another only while \`drivers\` turns it on), \`allow\` and \`deny\` (words of the safe-action guard, kept in lower case; the destructive words stay denied whatever \`allow\` says), \`allowOrigins\` (other origins a link may go to), \`slowMs\` (100–60000, default 3000) and \`login\` (\`{ vaultItem }\` only, the vault item of its login).`;
const VIEW = `\`settings\`: \`on\` (the loop on or off), \`drivers\` (\`puppeteer\`, \`selenium\`: \`true\` turned on; Playwright is always on) and \`targets\`. ${TARGET} With no target, nothing runs. \`coverage\`: for each target, its UI states as a compact list — \`routes\` (by route, at most 500: \`route\`, \`depth\`, \`visits\`, \`lastVisitedAt\`, \`changed\`, \`title\`), \`more\` (the routes not listed), \`states\`, \`visited\`, \`changed\`, \`lastVisitedAt\` — and \`frontier\`, the routes of its next audit slice, best first.`;

export const UI_AUDIT_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/ui-audit', tag: 'Jobs', summary: 'The UI audit loop: its settings and each target\'s coverage', description: `Issue #3232 part 2. ${VIEW}`, returns: '`{ settings, coverage }`' },
  { method: 'post', path: '/ui/api/ui-audit', tag: 'Jobs', summary: 'Set the UI audit loop\'s settings', description: `Issue #3232 part 2: the whole setting, defaults filled in. 400 for a field the hopper does not know, a value out of its range, a target named twice, or a driver that is off. Recorded as \`ui_audit.changed\`. It applies at the next audit slice, with no restart. A target removed keeps its UI graph. ${VIEW}`, role: 'admin', body: uiAuditBody, returns: '`{ settings, coverage }`', errors: [400] },
];

function view(t: TenantParts, settings: UiAuditSettings, now: Date): unknown {
  return { settings, coverage: settings.targets.map((x) => uiCoverageOf(x, t.store.uiGraph.states(x.name), now)) };
}

export function registerUiAuditRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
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
}
