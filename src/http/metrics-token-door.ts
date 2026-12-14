// The metrics token's door (issue #3076 part 4, design.md "Usage pull, part 4"): a request with `Authorization: Bearer
// hopper_mt_…` reads as the user whose metrics token it is, and only `GET /api/usage/metrics`: on any other route it is
// refused, so it never stands in for a session or an API token. It carries no role and no identity: it changes nothing and
// is no admin. The tenancy hook (tenants.ts) asks it after the request's session and before the API door.
import type { FastifyRequest } from 'fastify';
import { hashMetricsToken, metricsTokenId, metricsTokenIn, metricsTokenMatches } from '../domain/usage-metrics-token.ts';
import { markCredential } from './credential-uses.ts';
import type { Tenants } from './tenants.ts';

export const USAGE_METRICS_PATH = '/api/usage/metrics';

/**
 * The user the request's metrics token reads as, why it is refused, or undefined: the request carries none. Its answer is
 * recorded in the key history (issue #3407 part 2), a refused one too: under the user it read as, else under the user whose
 * history names the token (a revoked one).
 */
export function metricsTokenDoor(tenants: Pick<Tenants, 'list' | 'user'>, req: FastifyRequest): { userId: string } | { status: 401; error: string } | undefined {
  const token = metricsTokenIn(req.headers);
  if (token === undefined) return undefined;
  const tokenId = metricsTokenId(hashMetricsToken(token));
  const user = tenants.list().find((u) => metricsTokenMatches(tenants.user(u.id)?.store.settings.getUsageMetricsToken(), token));
  markCredential(req, { tokenId, label: 'metrics token', ...(user ? { userId: user.id } : {}) });
  if (req.method !== 'GET' || req.url.split('?')[0] !== USAGE_METRICS_PATH) return { status: 401, error: `a metrics token reads only GET ${USAGE_METRICS_PATH}` };
  return user ? { userId: user.id } : { status: 401, error: 'the metrics token is unknown or revoked' };
}
