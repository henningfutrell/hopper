// The usage event settings (issue #3019 part 3, design.md "Usage events"): an admin's choice of the harnesses whose usage
// events are kept, and how many days an event is kept. Read at each keep of a job's token use, so a change applies without a
// restart; a shorter retention drops the events past it at once. Read at GET /api/usage/event-settings.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HARNESSES, MAX_USAGE_EVENT_RETENTION_DAYS, retentionCut, usageEventSettingsOf, type UsageEventSettings } from '../../domain/usage-events.ts';
import type { Clock } from '../../domain/ports.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

/** Either field; one left out keeps its value. */
export const usageEventSettingsBody = z.strictObject({
  off: z.array(z.enum(HARNESSES)).max(HARNESSES.length).optional(),
  retentionDays: z.number().int().min(1).max(MAX_USAGE_EVENT_RETENTION_DAYS).optional(),
}).refine((b) => b.off !== undefined || b.retentionDays !== undefined, { message: 'name off or retentionDays' });

export const USAGE_EVENT_SETTINGS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage/event-settings', tag: 'Machines and usage', summary: 'The usage event settings', description: `Issue #3019 part 3: \`off\`, the harnesses (${HARNESSES.join(', ')}) whose usage events are not kept — the token ledger still counts their jobs, and their jobs show as unmetered with why —; \`retentionDays\`, how many days a usage event is kept (by its own time, else its read time). Default: every harness on, 90 days.`, returns: '`UsageEventSettings`' },
  { method: 'post', path: '/ui/api/usage/event-settings', tag: 'Machines and usage', summary: 'Change the usage event settings', description: `\`off\` (the whole list) or \`retentionDays\` (1 to ${MAX_USAGE_EVENT_RETENTION_DAYS}); one left out keeps its value (\`usage_events.settings_changed\`). Applies from the next keep of a job's token use, without a restart; the events past the retention go at once, and \`pruned\` says how many.`, role: 'admin', body: usageEventSettingsBody, returns: '`UsageEventSettings & { pruned: number }`', errors: [400] },
];

export const usageEventSettingsView = (t: Pick<TenantParts, 'store'>): UsageEventSettings => usageEventSettingsOf(t.store.settings.getUsageEvents());

export function registerUsageEventSettingsRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts; clock: Clock }): void {
  app.get('/api/usage/event-settings', async (req) => usageEventSettingsView(o.tenant(req)));
  app.post('/ui/api/usage/event-settings', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the usage event settings');
    const t = o.tenant(req);
    const patch = parseWith(usageEventSettingsBody, req.body);
    return t.store.tx(() => {
      const from = usageEventSettingsView(t);
      const to: UsageEventSettings = { off: patch.off ? HARNESSES.filter((h) => patch.off!.includes(h)) : from.off, retentionDays: patch.retentionDays ?? from.retentionDays };
      if (to.retentionDays !== from.retentionDays || to.off.join() !== from.off.join()) {
        t.store.settings.setUsageEvents(to);
        t.store.events.append({ type: 'usage_events.settings_changed', data: { from, to, by: personOf(s) } });
      }
      return { ...to, pruned: t.store.usageEvents.prune(retentionCut(to, o.clock.now())) };
    });
  });
}
