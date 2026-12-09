// The health list's knobs (issue #3341, design.md "The health list"), in Settings, an admin's: which sources count, from how
// many failures an item is critical, how long a cleared item stays listed, and how far back the records are read. Kept in
// the database, never in a file; read at each ask of the list, so a change applies with no restart.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MAX_RED_CLEARED_MINUTES, MAX_RED_CRITICAL_AT, MAX_RED_WINDOW_HOURS, RED_SOURCES, type RedSettings } from '../../domain/red.ts';
import { redSettingsIn } from '../../red/collect.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

/** Any field; one left out keeps its value. */
export const redSettingsBody = z.strictObject({
  off: z.array(z.enum(RED_SOURCES)).optional(),
  criticalAt: z.number().int().min(1).max(MAX_RED_CRITICAL_AT).optional(),
  clearedMinutes: z.number().int().min(0).max(MAX_RED_CLEARED_MINUTES).optional(),
  windowHours: z.number().int().min(1).max(MAX_RED_WINDOW_HOURS).optional(),
}).refine((b) => b.off !== undefined || b.criticalAt !== undefined || b.clearedMinutes !== undefined || b.windowHours !== undefined, { message: 'name off, criticalAt, clearedMinutes or windowHours' });

const ITEM = 'Each item: `id` (the same for the same source, part and cause), `source` (' + RED_SOURCES.map((s) => `\`${s}\``).join(', ') + '), `subsystem` (the part that failed: an agent call\'s caller such as `questions`, `review` or `plugin:<id>`, a source\'s name, a lane, a repository), `severity` (`critical` or `warning`), `what`, `firstSeen`, `lastSeen`, `count`, `related` (`project`, `repo`, `jobId`, `issue`, `agentCallId`, `url`, where known), `cause` in plain words, `fix` (`text`, and a `command` and a `setting` — a UI hash such as `#settings/questions` — where there is one), and `clearedAt` once the problem is gone.';

export const RED_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/red', tag: 'State', summary: 'The health list: every red item, with a suggested fix', description: `Issue #3341: every current red item across the hopper, read at each ask from each part's own records and state — the failed agent-call records of the window (\`error\`, \`timeout\`, \`cut_off\`, by the caller's subsystem), the waiting room watcher's runs that failed or were unread, job source syncs that failed, the GitHub writes of intake that failed, plugins that did not load, unhealthy lanes, red landing batches and their failed reverts and back-merges, failed self-updates, component watchers' failed checks and drift, and the Failures page's open problems and hand-offs (each links to its card there). Repeated failures of one part and cause are one item with a count. An item clears itself when the problem is gone — the next call of its part answered, the next sync worked —, stays listed with \`clearedAt\` for the settings' \`clearedMinutes\`, then leaves. \`red\`: how many items are not cleared. ${ITEM} Red first, then critical first, then the newest. Not cached. \`hopper red\` prints the same list.`, returns: '`RedList`' },
  { method: 'get', path: '/api/red-settings', tag: 'State', summary: 'The health list settings', description: `Issue #3341: \`off\`, the sources that do not count; \`criticalAt\`, from how many failures an item is critical (default 3); \`clearedMinutes\`, how long a cleared item stays listed (default 60; 0: it leaves at once); \`windowHours\`, how far back the records and events are read (default 24).`, returns: '`RedSettings`' },
  { method: 'post', path: '/ui/api/red-settings', tag: 'State', summary: 'Change the health list settings', description: `\`off\` (of ${RED_SOURCES.join(', ')}), \`criticalAt\` (1 to ${MAX_RED_CRITICAL_AT}), \`clearedMinutes\` (0 to ${MAX_RED_CLEARED_MINUTES}) or \`windowHours\` (1 to ${MAX_RED_WINDOW_HOURS}); one left out keeps its value (\`red.settings_changed\`). Applies at the next ask of the list, without a restart.`, role: 'admin', body: redSettingsBody, returns: '`RedSettings`', errors: [400] },
];

export function registerRedSettingsRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
  app.post('/ui/api/red-settings', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the health list settings');
    const t = o.tenant(req);
    const patch = parseWith(redSettingsBody, req.body);
    return t.store.tx(() => {
      const from = redSettingsIn(t.store);
      const to: RedSettings = {
        off: patch.off ? RED_SOURCES.filter((x) => patch.off!.includes(x)) : from.off, criticalAt: patch.criticalAt ?? from.criticalAt,
        clearedMinutes: patch.clearedMinutes ?? from.clearedMinutes, windowHours: patch.windowHours ?? from.windowHours,
      };
      if (JSON.stringify(to) !== JSON.stringify(from)) {
        t.store.settings.setRed(to);
        t.store.events.append({ type: 'red.settings_changed', data: { from, to, by: personOf(s) } });
      }
      return to;
    });
  });
}
