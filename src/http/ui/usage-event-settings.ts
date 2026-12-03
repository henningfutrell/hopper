// The usage event settings (issue #3019 part 3, design.md "Usage events"): an admin's choice of the harnesses whose usage
// events are kept, how many days an event is kept, and the harnesses whose jobs export to the usage receiver (part 4) or call their models through the model proxy (issue #3108). Read at each keep of a job's token use, so a change applies without a
// restart; a shorter retention drops the events past it at once. Read at GET /api/usage/event-settings.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HARNESS_NAME, HARNESSES, MAX_USAGE_EVENT_RETENTION_DAYS, PROXY_HARNESSES, RECEIVER_HARNESSES, retentionCut, usageEventSettingsOf, type UsageEventSettings } from '../../domain/usage-events.ts';
import type { Clock } from '../../domain/ports.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

/** The most harnesses `off` may name: the built-ins' and custom executor plugins' (part 7). */
const MAX_OFF = 100;

/** Any field; one left out keeps its value. */
export const usageEventSettingsBody = z.strictObject({
  off: z.array(z.string().regex(HARNESS_NAME)).max(MAX_OFF).optional(),
  retentionDays: z.number().int().min(1).max(MAX_USAGE_EVENT_RETENTION_DAYS).optional(),
  receiver: z.array(z.enum(RECEIVER_HARNESSES)).max(RECEIVER_HARNESSES.length).optional(),
  proxy: z.array(z.enum(PROXY_HARNESSES)).max(PROXY_HARNESSES.length).optional(),
}).refine((b) => b.off !== undefined || b.retentionDays !== undefined || b.receiver !== undefined || b.proxy !== undefined, { message: 'name off, retentionDays, receiver or proxy' });

export const USAGE_EVENT_SETTINGS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage/event-settings', tag: 'Machines and usage', summary: 'The usage event settings', description: `Issue #3019 part 3: \`off\`, the harnesses (${HARNESSES.join(', ')}, or the harness a custom executor plugin declares, part 7) whose usage events are not kept — the token ledger still counts their jobs, and their jobs show as unmetered with why —; \`retentionDays\`, how many days a usage event is kept (by its own time, else its read time); \`receiver\` (part 4), the harnesses (${RECEIVER_HARNESSES.join(', ')}) whose jobs export their OpenTelemetry log events to the usage receiver (\`POST /job/otel/v1/logs\`); \`proxy\` (issue #3108), the harnesses (${PROXY_HARNESSES.join(', ')}) whose jobs call their models through the model proxy (\`POST /job/model/<provider>/…\`). \`harnesses\` (part 7): the harnesses \`off\` may name now — the built-ins, each one an executor plugin declares, and one still off. Default: every harness on, 90 days, the receiver and the proxy off.`, returns: '`UsageEventSettings & { harnesses: string[] }`' },
  { method: 'post', path: '/ui/api/usage/event-settings', tag: 'Machines and usage', summary: 'Change the usage event settings', description: `\`off\` (the whole list), \`retentionDays\` (1 to ${MAX_USAGE_EVENT_RETENTION_DAYS}) \`receiver\` or \`proxy\` (each the whole list); one left out keeps its value (\`usage_events.settings_changed\`). Applies from the next keep of a job's token use (the receiver and the proxy: from the next start of a job), without a restart; the events past the retention go at once, and \`pruned\` says how many.`, role: 'admin', body: usageEventSettingsBody, returns: '`UsageEventSettings & { pruned: number }`', errors: [400] },
];

export const usageEventSettingsView = (t: Pick<TenantParts, 'store'>): UsageEventSettings => usageEventSettingsOf(t.store.settings.getUsageEvents());

/**
 * The harnesses a person may turn off (part 7): the built-ins', then each other harness an executor plugin declares, then one
 * still off that no plugin declares now.
 */
export function harnessesOf(t: Pick<TenantParts, 'plugins'>, s: UsageEventSettings): string[] {
  const declared = t.plugins.report().plugins.flatMap((p) => (p.harness ? [p.harness.harness] : []));
  return [...new Set<string>([...HARNESSES, ...[...declared].sort(), ...s.off])];
}

export function registerUsageEventSettingsRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts; clock: Clock }): void {
  app.get('/api/usage/event-settings', async (req) => { const t = o.tenant(req), s = usageEventSettingsView(t); return { ...s, harnesses: harnessesOf(t, s) }; });
  app.post('/ui/api/usage/event-settings', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the usage event settings');
    const t = o.tenant(req);
    const patch = parseWith(usageEventSettingsBody, req.body);
    return t.store.tx(() => {
      const from = usageEventSettingsView(t);
      const to: UsageEventSettings = {
        off: patch.off ? [...new Set(patch.off)].sort() : from.off, retentionDays: patch.retentionDays ?? from.retentionDays,
        receiver: patch.receiver ? RECEIVER_HARNESSES.filter((h) => patch.receiver!.includes(h)) : from.receiver,
        proxy: patch.proxy ? PROXY_HARNESSES.filter((h) => patch.proxy!.includes(h)) : from.proxy,
      };
      if (to.retentionDays !== from.retentionDays || to.off.join() !== from.off.join() || to.receiver.join() !== from.receiver.join() || to.proxy.join() !== from.proxy.join()) {
        t.store.settings.setUsageEvents(to);
        t.store.events.append({ type: 'usage_events.settings_changed', data: { from, to, by: personOf(s) } });
      }
      return { ...to, pruned: t.store.usageEvents.prune(retentionCut(to, o.clock.now()), o.clock.now().toISOString()) };
    });
  });
}
