// Signals (issue #3164, design.md "Signals"): the read of the durable intake records, and the groups of Signals that share an
// entity link. No route here records a Signal: intake does, and a signed webhook's delivery (part 3, POST /signals/webhook/<source>).
// The signed webhooks (part 3): each one's place and its signing secret's metadata; an admin makes or removes the secret.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parseSignalLink } from '../../domain/signals.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { TenantParts } from '../tenants.ts';

export const signalWebhookBody = z.strictObject({ source: z.string().min(1).max(100), action: z.enum(['make', 'remove']) });

const WEBHOOK_VIEW = 'Each `{ source, path, header, secret }`: `path`, where its deliveries go (`/signals/webhook/<source>`); `header`, the header that carries the signature (`x-hopper-signature-256: sha256=<hex>`, the HMAC-SHA256 of the body as sent); `secret`, whether its signing secret is set, who made it, when, and its last 4 characters, never its value.';

export const signalsQuery = z.strictObject({ link: z.string().min(3).max(300).optional(), limit: z.coerce.number().int().min(1).max(500).optional() });

export const SIGNAL_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/waiting-room/signals', tag: 'Jobs', summary: 'The Signals', description: 'Issue #3164: each Signal, the durable intake record of a work trigger — today each item a job source offered —, kept once per dedupe key (`key`, the item\'s key), newest first, at most `limit` (default 100); with `link` (`kind:ref`, e.g. `pull-request:owner/name#9`), only those that name that entity. Each `{ id, key, sourceType, source, summary, url?, links, payload, provenance, trust, priority, hot, wait, receivedAt, jobIds }`: `links`, each `{ kind: repo | issue | pull-request | merge-request | service | thread | incident, ref }`; `trust` `trusted`, `approved`, `pending` (its source judges origins and has not yet) or `unjudged`; `hot` and `wait`, whether it carries the waiting room\'s hot or wait tag; `jobIds`, each job it made, oldest first. `groups`: Signal correlation, each `{ link, signalIds }`, the Signals read that share an entity link other than a repository. Not `SourceSignal`, a job source\'s cancel or finish of a job taken. 400: a `link` of no known kind.', query: signalsQuery, returns: '`{ signals, groups }`', errors: [400] },
  { method: 'get', path: '/api/waiting-room/signal-webhooks', tag: 'Jobs', summary: 'The signed webhooks', description: `Issue #3164 part 3: each running \`signed-webhook\` job source (a signal source: add an instance to the plugins config). ${WEBHOOK_VIEW} \`problem\`: why no secret can be kept now (no master key).`, returns: '`{ webhooks, problem? }`' },
  { method: 'post', path: '/ui/api/waiting-room/signal-webhooks', tag: 'Jobs', summary: 'Make or remove a signed webhook\'s signing secret', description: `Issue #3164 part 3. \`make\`: a new signing secret for the \`signed-webhook\` source \`source\` (32 random bytes, hex), kept sealed in the user's vault as a system secret and answered once (\`generatedSecret\`); a second make rotates it, and a delivery signed with the old one is refused. \`remove\`: none, so \`POST /signals/webhook/<source>\` takes nothing. 404: no running \`signed-webhook\` source of that name. 503: no master key. ${WEBHOOK_VIEW}`, role: 'admin', body: signalWebhookBody, returns: 'the webhook (with `generatedSecret` after a make)', errors: [400, 404, 503] },
];

export function registerSignalRoutes(app: FastifyInstance, o: {
  tenant: (req: FastifyRequest) => TenantParts; admin: { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> }; by: (req: FastifyRequest, what: string) => string;
}): void {
  app.get('/api/waiting-room/signal-webhooks', async (req) => o.tenant(req).signalWebhooks.view());
  app.post('/ui/api/waiting-room/signal-webhooks', o.admin, async (req, reply) => {
    const by = o.by(req, 'change a signed webhook\'s signing secret');
    const { source, action } = parseWith(signalWebhookBody, req.body);
    const r = o.tenant(req).signalWebhooks.change(source, action, by);
    if ('refused' in r) throw new HttpError(r.refused, r.error);
    reply.header('cache-control', 'no-store');
    return r;
  });
  app.get('/api/waiting-room/signals', async (req) => {
    const q = parseWith(signalsQuery, req.query);
    const link = q.link === undefined ? undefined : parseSignalLink(q.link);
    if (q.link !== undefined && !link) throw new HttpError(400, 'link: kind:ref, the kind one of repo, issue, pull-request, merge-request, service, thread, incident');
    return o.tenant(req).engine.signalsView({ ...(link ? { link } : {}), ...(q.limit ? { limit: q.limit } : {}) });
  });
}
