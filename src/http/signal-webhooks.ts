// Signed webhooks (issue #3164 part 3, design.md "Signals: signed webhooks"): POST /signals/webhook/<source>, a delivery to
// a user's `signed-webhook` job source, signed with that source's signing secret. Off /api/: no session; the signature is
// its check. Each user with a running source of that name and a secret is asked in turn: the one whose secret the signature
// holds under keeps it as a Signal (202; the same delivery id again: 200, the kept one). It makes no job: a person approves
// its request card in Intake first. It changes no job, question, webhook or setting.
import type { FastifyInstance } from 'fastify';
import { SIGNAL_WEBHOOK_PATH } from '../domain/signal-webhook.ts';
import { HttpError } from './errors.ts';
import type { Tenants } from './tenants.ts';

/** The largest body taken. */
const BODY_LIMIT = 256 * 1024;

export function signalWebhookRoutes(app: FastifyInstance, o: { tenants: Pick<Tenants, 'list' | 'user'> }): void {
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: BODY_LIMIT }, (_req, body, done) => { done(null, body); });
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: BODY_LIMIT }, (_req, _body, done) => {
      done(new HttpError(415, 'a signed webhook delivery is taken as JSON only: send it with the content type application/json'), undefined);
    });
    scope.post<{ Params: { source: string } }>(`${SIGNAL_WEBHOOK_PATH}/:source`, async (req, reply) => {
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      reply.header('cache-control', 'no-store');
      let refused: string | undefined;
      for (const user of o.tenants.list()) {
        const r = o.tenants.user(user.id)?.signalWebhooks.receive(req.params.source, req.headers, body);
        if (r?.kind === 'taken') return reply.code(r.status).send(r.body);
        if (r?.kind === 'refused') refused = r.why;
      }
      if (refused) return reply.code(401).send({ error: refused });
      return reply.code(404).send({ error: 'no signed webhook of that name, or its signing secret is not made' });
    });
  });
}
