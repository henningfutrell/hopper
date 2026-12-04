// The UI audit loop's settings and coverage (issue #3232 part 2, design.md "UI audit loop"): the loop on or off, the browser
// drivers an admin turned on, and each UI audit target; and each target's coverage, read from the UI graph. Kept in the
// database, never in a file; read fresh at each request, so a change applies with no restart. A target's login is named
// by its vault item only: no route takes or answers a secret here. Least role to change: admin. Part 3: an audit slice's
// report, sent by its runner (operator), folds its visits into the UI graph and keeps each UI finding as a pending Signal, once
// per finding key, so a finding sent again opens nothing new.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { uiCoverageOf } from '../../domain/ui-audit-coverage.ts';
import { uiFindingSignalOf } from '../../domain/ui-audit-findings.ts';
import { foldSlice, findingCountsOf } from '../../domain/ui-audit-slice.ts';
import { signalRuleFor } from '../../domain/signal-rules.ts';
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

const text = (max: number) => z.string().max(max);
const element = z.strictObject({
  selector: text(500), kind: z.enum(['link', 'button', 'input', 'select', 'form', 'other']), name: text(300), role: text(100).optional(),
  href: text(2000).optional(), type: text(50).optional(), formAction: text(2000).optional(), method: text(20).optional(), enabled: z.boolean(),
});
const action = z.strictObject({ verb: z.enum(['follow', 'click', 'fill', 'select', 'submit']), selector: text(500) });
export const uiSliceBody = z.strictObject({
  target: z.string().min(1).max(40),
  visits: z.array(z.strictObject({
    observation: z.strictObject({
      url: z.string().url().max(2000), status: z.number().int().min(0).max(999), title: text(300), loadMs: z.number().min(0).max(3_600_000),
      elements: z.array(element).max(1000), consoleErrors: z.array(text(2000)).max(100),
      failedRequests: z.array(z.strictObject({ url: text(2000), status: z.number().int().min(0).max(999) })).max(200),
      overflowX: z.boolean(), a11y: z.array(z.strictObject({ selector: text(500), rule: text(100) })).max(200),
    }),
    allowedActions: z.number().int().min(0).max(10_000), from: text(2000).optional(), action: action.optional(),
  })).min(1).max(500),
});

const TARGET = `A target: \`name\` (1–40 lower-case letters, digits or \`-\`), \`baseUrl\` (http or https, no user, password, query or fragment; kept with no trailing slash), \`on\` (default \`true\`), \`everyMinutes\` (5–1440, default 60), \`budget\` (\`seconds\` 30–1800, default 300; \`steps\` 1–500, default 50; \`depth\` 1–20, default 6), \`checks\` (default all: ${UI_AUDIT_CHECKS.map((c) => `\`${c}\``).join(', ')}), \`driver\` (${UI_DRIVERS.map((d) => `\`${d}\``).join(', ')}; default \`playwright\`; another only while \`drivers\` turns it on), \`allow\` and \`deny\` (words of the safe-action guard, kept in lower case; the destructive words stay denied whatever \`allow\` says), \`allowOrigins\` (other origins a link may go to), \`slowMs\` (100–60000, default 3000) and \`login\` (\`{ vaultItem }\` only, the vault item of its login).`;
const VIEW = `\`settings\`: \`on\` (the loop on or off), \`drivers\` (\`puppeteer\`, \`selenium\`: \`true\` turned on; Playwright is always on) and \`targets\`. ${TARGET} With no target, nothing runs. \`coverage\`: for each target, its UI states as a compact list — \`routes\` (by route, at most 500: \`route\`, \`depth\`, \`visits\`, \`lastVisitedAt\`, \`changed\`, \`title\`), \`more\` (the routes not listed), \`states\`, \`visited\`, \`changed\`, \`lastVisitedAt\` — and \`frontier\`, the routes of its next audit slice, best first.`;

export const UI_AUDIT_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/ui-audit', tag: 'Jobs', summary: 'The UI audit loop: its settings and each target\'s coverage', description: `Issue #3232 part 2. ${VIEW}`, returns: '`{ settings, coverage }`' },
  { method: 'post', path: '/ui/api/ui-audit/slices', tag: 'Jobs', summary: 'Keep an audit slice\'s report', description: 'Issue #3232 part 3: what the explorer saw on each visit of one audit slice of `target`, sent by its runner. `visits`, in the order made (1–500): `observation` (what the browser driver saw: `url`, `status`, `title`, `loadMs`, `elements`, `consoleErrors`, `failedRequests`, `overflowX`, `a11y`; no page text but the title), `allowedActions` (how many actions the safe-action guard allowed there), and `from` and `action` (the UI state it came from and the action it took there). Each visit updates its UI state and adds the routes its links name; a visit off the target\'s origin is skipped. Each UI finding of the target\'s checks is kept as a pending Signal (source type `ui-audit`), once per finding key: a finding sent again opens nothing new. Recorded as `ui_audit.slice_recorded`. 404 for a target the settings do not name.', role: 'operator', body: uiSliceBody, returns: '`{ visited, discovered, changed, skipped, findings, newFindings }`', errors: [400, 404] },
  { method: 'post', path: '/ui/api/ui-audit', tag: 'Jobs', summary: 'Set the UI audit loop\'s settings', description: `Issue #3232 part 2: the whole setting, defaults filled in. 400 for a field the hopper does not know, a value out of its range, a target named twice, or a driver that is off. Recorded as \`ui_audit.changed\`. It applies at the next audit slice, with no restart. A target removed keeps its UI graph. ${VIEW}`, role: 'admin', body: uiAuditBody, returns: '`{ settings, coverage }`', errors: [400] },
];

function view(t: TenantParts, settings: UiAuditSettings, now: Date): unknown {
  return { settings, coverage: settings.targets.map((x) => uiCoverageOf(x, t.store.uiGraph.states(x.name), now, findingCountsOf(x.name, t.store.signals.withPrefix(`ui-audit:${x.name}:`, 5000)))) };
}

export function registerUiAuditRoutes(app: FastifyInstance, o: { admin: Guard; operator: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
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
  app.post('/ui/api/ui-audit/slices', o.operator, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to send an audit slice');
    const body = parseWith(uiSliceBody, req.body), t = o.tenant(req);
    const target = t.store.settings.getUiAuditSettings().targets.find((x) => x.name === body.target);
    if (!target) throw new HttpError(404, `no UI audit target is named ${body.target}`);
    const at = new Date().toISOString(), rules = t.store.settings.getSignalRules()?.rules ?? [];
    const kept = t.store.tx(() => {
      const fold = foldSlice(target, t.store.uiGraph.states(target.name), body.visits, at);
      t.store.uiGraph.putStates(fold.states);
      for (const x of fold.transitions) t.store.uiGraph.putTransition(x);
      const fresh = fold.findings.map((f) => {
        const draft = uiFindingSignalOf(f, target.baseUrl);
        if (signalRuleFor(rules, draft, 'hot')) draft.hot = true;
        return t.store.signals.record(draft, `sig_${randomUUID()}`, at);
      }).filter((r) => !r.replayed).map((r) => r.signal);
      const counts = { visited: fold.visited, discovered: fold.discovered, changed: fold.changed, skipped: fold.skipped, findings: fold.findings.length, newFindings: fresh.length };
      t.store.events.append({ type: 'ui_audit.slice_recorded', data: { by: personOf(s), target: target.name, ...counts } });
      return { counts, fresh };
    });
    for (const signal of kept.fresh) t.engine.signalReceived(signal);
    return kept.counts;
  });
}
