// The acting person keys (issue #3149, design.md "The acting person on a machine"): the public halves of the keys the
// hopper signs each acting person token with, as a JWK set, so a client target checks a token itself. Behind the Host
// guard like every route; no session or token: a public key is no secret.
//
//   GET /.well-known/jwks.json   { keys: [...] }: no key before the hopper signed its first token. It changes and records nothing.
import type { FastifyInstance } from 'fastify';
import { JWKS_PATH, type PublicJwk } from '../client/acting-person.ts';

export function actingPersonKeyRoutes(app: FastifyInstance, o: { jwks: () => Promise<{ keys: PublicJwk[] }> }): void {
  app.get(JWKS_PATH, async (_req, reply) => reply.header('cache-control', 'max-age=300').type('application/jwk-set+json').send(await o.jwks()));
}
