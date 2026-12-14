// Signals (issue #3164, design.md "Signals"): the read of the durable intake records, and the groups of Signals that share an
// entity link. No route here records a Signal: intake does, and a signed webhook's delivery (part 3, POST /signals/webhook/<source>).
// The signed webhooks (part 3): each one's place and its signing secret's metadata; an admin makes or removes the secret.
// The Signal rules (part 4): an admin sets them; they apply at the next sync and to the next delivery.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parseSignalLink, SIGNAL_LINK_KINDS } from '../../domain/signals.ts';
import { signalRulesProblem, type SignalRule } from '../../domain/signal-rules.ts';
import { ROOM_SCOPES } from '../../domain/waiting-room.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import { userIdOf, type TenantParts } from '../tenants.ts';
import { signalWebhookKeyId } from '../../domain/signal-webhook.ts';
import { credentialStepOf } from '../credential-uses.ts';

export const signalWebhookBody = z.discriminatedUnion('action', [
  z.strictObject({ source: z.string().min(1).max(100), action: z.enum(['make', 'remove']) }),
  z.strictObject({ source: z.string().min(1).max(100), action: z.literal('set'), value: z.string().trim().min(16).max(1000) }),
]);

const WEBHOOK_VIEW = 'Each `{ source, path, header, format, secretFrom, secret, problem? }` (issue #3294 part 6: `format` is a Signal format plugin instance, by its name in the plugins config; `problem`, why it does not run, then `header` is empty and the webhook takes no delivery): `path`, where its deliveries go (`/signals/webhook/<source>`); `header`, the header that carries the signature (for `format` `hopper`, `x-hopper-signature-256: sha256=<hex>`, the HMAC-SHA256 of the body as sent; `sentry`, `sentry-hook-signature`; `pagerduty`, `x-pagerduty-signature`; `cloudwatch` and `dynatrace`, part 9, `x-hopper-token`, the signing secret itself; `slack`, part 10, `x-slack-signature`; `teams`, `authorization`; `zoom`, part 11, `x-zm-signature`; `transcript`, as `hopper`); `secretFrom`, who makes its signing secret (`hopper`, or `provider`: an admin sets the one the provider made); `secret`, whether its signing secret is set, who set it, when, and its last 4 characters, never its value.';

export const signalRulesBody = z.strictObject({
  rules: z.array(z.strictObject({
    name: z.string().max(100), scope: z.enum(ROOM_SCOPES as [SignalRule['scope'] & string, ...(SignalRule['scope'] & string)[]]).optional(), target: z.string().max(200).optional(),
    labels: z.array(z.string().max(100)).max(20).optional(), links: z.array(z.enum(SIGNAL_LINK_KINDS as [string, ...string[]])).max(7).optional(),
    minPriority: z.number().optional(), approve: z.boolean(), hot: z.boolean(),
  })).max(100),
});

const RULES = 'Each rule `{ name, scope?, target?, labels?, links?, minPriority?, approve, hot }`: `scope` and `target`, where it applies — an organisation (`org`), a repository (`repo`, `owner/name`) or a signal source by its name (`source`); absent, every Signal —; `labels`, the Signal carries one of them (case ignored); `links`, it names an entity of one of these kinds; `minPriority`, its priority is this or more; each condition given must hold. `approve`: a signed webhook\'s pending Signal it matches is approved at the next sync, in place of a person (`source.request_auto_approved`, rule `signal-rule`, actor its name). `hot`: the job of a Signal it matches takes the waiting room\'s hot fast path (a wait tag still wins). Of the rules that match, a source\'s is read first, then a repository\'s, an organisation\'s, every Signal\'s, then in order.';

export const signalsQuery = z.strictObject({ link: z.string().min(3).max(300).optional(), limit: z.coerce.number().int().min(1).max(500).optional() });

export const SIGNAL_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/waiting-room/signals', tag: 'Jobs', summary: 'The Signals', description: 'Issue #3164: each Signal, the durable intake record of a work trigger — today each item a job source offered —, kept once per dedupe key (`key`, the item\'s key), newest first, at most `limit` (default 100); with `link` (`kind:ref`, e.g. `pull-request:owner/name#9`), only those that name that entity. Each `{ id, key, sourceType, source, summary, url?, links, payload, provenance, trust, priority, hot, wait, receivedAt, jobIds }`: `links`, each `{ kind: repo | issue | pull-request | merge-request | service | thread | incident, ref }`; `trust` `trusted`, `approved`, `pending` (its source judges origins and has not yet) or `unjudged`; `hot` and `wait`, whether it carries the waiting room\'s hot or wait tag; `jobIds`, each job it made, oldest first. `groups`: Signal correlation, each `{ link, signalIds }`, the Signals read that share an entity link other than a repository. Not `SourceSignal`, a job source\'s cancel or finish of a job taken. 400: a `link` of no known kind.', query: signalsQuery, returns: '`{ signals, groups }`', errors: [400] },
  { method: 'get', path: '/api/waiting-room/signal-webhooks', tag: 'Jobs', summary: 'The signed webhooks', description: `Issue #3164 part 3: each running \`signed-webhook\` job source (a signal source: add an instance to the plugins config). ${WEBHOOK_VIEW} \`problem\`: why no secret can be kept now (no master key).`, returns: '`{ webhooks, problem? }`' },
  { method: 'post', path: '/ui/api/waiting-room/signal-webhooks', tag: 'Jobs', summary: 'Make, set or remove a signed webhook\'s signing secret', description: `Issue #3164 part 3. \`make\`: a new signing secret for the \`signed-webhook\` source \`source\` (32 random bytes, hex), kept sealed in the user's vault as a system secret and answered once (\`generatedSecret\`); a second make rotates it, and a delivery signed with the old one is refused. \`make\` also for the token formats (part 9: \`cloudwatch\`, \`dynatrace\`) and the meeting notes format (part 11: \`transcript\`). \`set\` (part 8, a provider's format: \`sentry\`, \`pagerduty\`, part 10 \`slack\`, \`teams\`, and part 11 \`zoom\`): \`value\`, the secret the provider made (16 to 1000 characters), kept the same way and never answered. \`remove\`: none, so \`POST /signals/webhook/<source>\` takes nothing. 400: \`make\` for a provider's format, or \`set\` for the hopper's. 404: no running \`signed-webhook\` source of that name. 503: no master key. ${WEBHOOK_VIEW}`, role: 'admin', body: signalWebhookBody, returns: 'the webhook (with `generatedSecret` after a make)', errors: [400, 404, 503] },
  { method: 'get', path: '/api/waiting-room/signal-rules', tag: 'Jobs', summary: 'The Signal rules', description: `Issue #3164 part 4: the user's Signal rules, and the default (none). ${RULES}`, returns: '`{ rules, defaults }`' },
  { method: 'post', path: '/ui/api/waiting-room/signal-rules', tag: 'Jobs', summary: 'Set the Signal rules', description: `Issue #3164 part 4: the whole list. ${RULES} They apply at the next sync and to the next delivery, with no restart; a job made already keeps its fast path. 400: a name with spaces at its ends or of another rule, a rule that neither approves nor is hot, a scope with no target or a target with no scope, a repository target that is not \`owner/name\`, a \`minPriority\` out of 0 to 100, or a rule that approves with no scope and no condition. Recorded as \`waiting_room.signal_rules_changed\`.`, role: 'admin', body: signalRulesBody, returns: '`{ rules }`', errors: [400] },
];

export function registerSignalRoutes(app: FastifyInstance, o: {
  tenant: (req: FastifyRequest) => TenantParts; admin: { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> }; by: (req: FastifyRequest, what: string) => string;
}): void {
  app.get('/api/waiting-room/signal-webhooks', async (req) => o.tenant(req).signalWebhooks.view());
  app.post('/ui/api/waiting-room/signal-webhooks', o.admin, async (req, reply) => {
    const by = o.by(req, 'change a signed webhook\'s signing secret');
    const { source, ...change } = parseWith(signalWebhookBody, req.body);
    const r = o.tenant(req).signalWebhooks.change(source, change, by);
    if ('refused' in r) throw new HttpError(r.refused, r.error);
    // The key history (issue #3407 part 2): each make, set and remove of the secret is a step of the webhook's life.
    const userId = userIdOf(req);
    if (userId !== undefined) credentialStepOf(req, { userId, credential: { tokenId: signalWebhookKeyId(source), label: `signed webhook ${source}` }, action: `signal_webhook.secret_${change.action === 'make' ? 'made' : change.action === 'set' ? 'set' : 'removed'}`, reason: `by ${by}` });
    reply.header('cache-control', 'no-store');
    return r;
  });
  app.get('/api/waiting-room/signal-rules', async (req) => o.tenant(req).engine.signalRulesView());
  app.post('/ui/api/waiting-room/signal-rules', o.admin, async (req) => {
    const by = o.by(req, 'set the Signal rules');
    const rules = { rules: parseWith(signalRulesBody, req.body).rules as SignalRule[] };
    const problem = signalRulesProblem(rules);
    if (problem) throw new HttpError(400, problem);
    return { rules: o.tenant(req).engine.setSignalRules(rules, by).rules };
  });
  app.get('/api/waiting-room/signals', async (req) => {
    const q = parseWith(signalsQuery, req.query);
    const link = q.link === undefined ? undefined : parseSignalLink(q.link);
    if (q.link !== undefined && !link) throw new HttpError(400, 'link: kind:ref, the kind one of repo, issue, pull-request, merge-request, service, thread, incident');
    return o.tenant(req).engine.signalsView({ ...(link ? { link } : {}), ...(q.limit ? { limit: q.limit } : {}) });
  });
}
