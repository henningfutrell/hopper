// The agent-call records' knobs (issue #3317, design.md "Agent-call records"), in Settings, an admin's: whether the hopper
// records each agent or model call, how many days a record is kept, and the size cap of a record's dialogue. Kept in the
// database, never in a file; read at each call, so a change applies with no restart. A shorter retention removes the older
// records at once.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  agentCallRetentionCut, agentCallSettingsOf, MAX_AGENT_CALL_RECORD_BYTES, MAX_AGENT_CALL_RETENTION_DAYS, MIN_AGENT_CALL_RECORD_BYTES, type AgentCallSettings,
} from '../../domain/agent-calls.ts';
import type { Clock } from '../../domain/ports.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

/** Any field; one left out keeps its value. */
export const agentCallSettingsBody = z.strictObject({
  on: z.boolean().optional(),
  retentionDays: z.number().int().min(1).max(MAX_AGENT_CALL_RETENTION_DAYS).optional(),
  maxRecordBytes: z.number().int().min(MIN_AGENT_CALL_RECORD_BYTES).max(MAX_AGENT_CALL_RECORD_BYTES).optional(),
}).refine((b) => b.on !== undefined || b.retentionDays !== undefined || b.maxRecordBytes !== undefined, { message: 'name on, retentionDays or maxRecordBytes' });

export const AGENT_CALL_SETTINGS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/agent-call-settings', tag: 'Machines and usage', summary: 'The agent-call record settings', description: 'Issue #3317: `on`, whether the hopper records each agent or model call it starts or that passes through it — its caller, callee, scope, class, tokens, cost, time, outcome and dialogue, scrubbed of secrets —; `retentionDays`, how many days a record is kept, by its start; `maxRecordBytes`, the most bytes of a record\'s dialogue, as JSON before it is compressed (turns past it are left out, and the record says so). Default: on, 30 days, 1 MiB.', returns: '`AgentCallSettings`' },
  { method: 'post', path: '/ui/api/agent-call-settings', tag: 'Machines and usage', summary: 'Change the agent-call record settings', description: `\`on\`, \`retentionDays\` (1 to ${MAX_AGENT_CALL_RETENTION_DAYS}) or \`maxRecordBytes\` (${MIN_AGENT_CALL_RECORD_BYTES} to ${MAX_AGENT_CALL_RECORD_BYTES}); one left out keeps its value (\`agent_calls.settings_changed\`). Applies from the next call, without a restart; the complete records past the retention go at once, and \`pruned\` says how many.`, role: 'admin', body: agentCallSettingsBody, returns: '`AgentCallSettings & { pruned: number }`', errors: [400] },
];

export const agentCallSettingsView = (t: Pick<TenantParts, 'store'>): AgentCallSettings => agentCallSettingsOf(t.store.settings.getAgentCalls());

export function registerAgentCallSettingsRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts; clock: Clock }): void {
  app.get('/api/agent-call-settings', async (req) => agentCallSettingsView(o.tenant(req)));
  app.post('/ui/api/agent-call-settings', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the agent-call record settings');
    const t = o.tenant(req);
    const patch = parseWith(agentCallSettingsBody, req.body);
    return t.store.tx(() => {
      const from = agentCallSettingsView(t);
      const to: AgentCallSettings = { on: patch.on ?? from.on, retentionDays: patch.retentionDays ?? from.retentionDays, maxRecordBytes: patch.maxRecordBytes ?? from.maxRecordBytes };
      if (to.on !== from.on || to.retentionDays !== from.retentionDays || to.maxRecordBytes !== from.maxRecordBytes) {
        t.store.settings.setAgentCalls(to);
        t.store.events.append({ type: 'agent_calls.settings_changed', data: { from, to, by: personOf(s) } });
      }
      return { ...to, pruned: t.store.agentCalls.prune(agentCallRetentionCut(to, o.clock.now())) };
    });
  });
}
