// The key history's reads (issue #3407, design.md "The key history"): `GET /api/api-tokens/:id/usage` lists what one of the
// user's grants or API tokens did — each request made with it and each step of its life, newest first, with filters by time,
// route and result —, and names the credential: its owner, label, holder, when it was made, when and from where it was last
// used, and whether it still lives. A revoked or expired one keeps its history until the retention removes it. Only the
// user's own credentials; never a token or a full hash. The list of grants and API tokens takes each one's last request too.
// Part 2: the user's other keys too — the metrics token, a lane pool key, a signed webhook —, by the id `keys` lists. Part 3:
// a client target's machine key (`mk-`) and a job's proxy token (`jp-<job id>`).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CREDENTIAL_USE_PAGE, CREDENTIAL_USE_PAGE_MAX, CREDENTIAL_USE_RESULTS, credentialUseCursor, credentialUseCursorOf, credentialUseFilterProblem,
  otherKeyKindOf, type CredentialKind, type CredentialLastUse, type CredentialSummary, type CredentialUsePage, type CredentialUseRepository,
} from '../../domain/credential-uses.ts';

/**
 * The step of each kind's life that made it: what a key that no longer lives was made at. A job's proxy token has none: the
 * hopper derives it, and its job's start is when it was made (`jobStartedAt`).
 */
const MADE: Record<Exclude<CredentialKind, 'job-proxy-token'>, string> = {
  grant: 'api_grant.minted', 'api-token': 'api_token.minted', 'metrics-token': 'metrics_token.minted', 'lane-pool-key': 'lane_pool_key.issued', 'signal-webhook': 'signal_webhook.secret_made',
  'machine-key': 'machine_key.joined',
};
import type { ApiGrantView, ApiTokenView } from '../../domain/types.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { userIdOf } from '../tenants.ts';
import type { ApiGrants } from './api-grants.ts';
import type { UiSessions } from './sessions.ts';
import type { OtherKeys } from './other-keys.ts';

const text = (what: string) => z.string().min(1).max(300).optional().describe(what);
export const credentialUsesQuery = z.strictObject({
  since: text('the entries at this ISO time or after'),
  until: text('the entries before this ISO time'),
  route: text('a route as registered (`/api/jobs/:id`), the start of a path asked (`/api/jobs`), or a named action (`approve`, `api_grant.refreshed`)'),
  result: z.enum(CREDENTIAL_USE_RESULTS).optional().describe(`one of ${CREDENTIAL_USE_RESULTS.join(', ')}`),
  cursor: text('the `next` of the page before'),
  limit: z.coerce.number().int().min(1).max(CREDENTIAL_USE_PAGE_MAX).optional().describe(`how many entries at most (default ${CREDENTIAL_USE_PAGE})`),
});

export const CREDENTIAL_USE_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/api-tokens/:id/usage', tag: 'API tokens', summary: 'The key history of a grant or an API token', description: `Issue #3407: what one of the request's user's grants or API tokens did, by its id as \`GET /api/api-tokens\` lists it (a grant's id also lists the requests of each API token it issued), newest first: each request made with it (\`kind\` \`request\`: \`method\`, \`route\` as registered, \`path\`, the named \`action\` of a route with several, the \`target\` it acted on, \`status\`, \`outcome\` \`allowed\` or \`refused\` with the \`reason\` of a refusal, and \`from\`, the caller as the sign-in limit counts it) and each step of its life (\`kind\` \`lifecycle\`, \`action\` \`api_grant.minted\`, \`api_grant.refreshed\`, \`api_grant.updated\`, \`api_grant.reuse_detected\`, \`api_grant.revoked\`, \`api_token.minted\` or \`api_token.ended\`). A refused request is there too: a scope, a box flag, a DPoP proof, Access, or an expired or revoked token. \`credential\`: its \`kind\` (\`grant\` or \`api-token\`), its owner \`userId\`, \`label\`, \`holder\`, \`createdAt\`, \`lastUsedAt\` and \`lastUsedFrom\` (its last request, or its last refresh when that is later), and \`live\`: a revoked or expired one keeps its history until the retention removes it (\`usageRetentionDays\`). The filters combine: the time range \`since\`/\`until\`, \`route\` and \`result\`. \`next\` is the \`cursor\` of the next, older page. An entry names a credential only by its id, never by its token or its full hash. 404 when the user has no such credential and no history of one.`, query: credentialUsesQuery, returns: '`CredentialUsePage` `{ credential, uses, next? }`', errors: [400, 401, 404] },
];

/** The views with each one's last request, when it is later than what they say: when, and from where. */
export function withLastUses(l: { grants: ApiGrantView[]; tokens: ApiTokenView[] }, last: Map<string, CredentialLastUse>): { grants: ApiGrantView[]; tokens: ApiTokenView[] } {
  const later = <V extends { lastUsedAt?: string; lastUsedFrom?: string }>(v: V, u: CredentialLastUse | undefined): V => {
    if (!u || (v.lastUsedAt !== undefined && v.lastUsedAt > u.at)) return v;
    const { lastUsedFrom: _from, ...rest } = v;
    return { ...rest, lastUsedAt: u.at, ...(u.from === undefined ? {} : { lastUsedFrom: u.from }) } as V;
  };
  return { grants: l.grants.map((g) => later(g, last.get(g.id))), tokens: l.tokens.map((t) => later(t, last.get(t.id))) };
}

export function registerCredentialUseRoutes(app: FastifyInstance, o: { grants: Pick<ApiGrants, 'list'>; sessions: Pick<UiSessions, 'apiTokens'>; uses: CredentialUseRepository; otherKeys: OtherKeys;
  /** When the user's job started (part 3): when its proxy token was made. */
  jobStartedAt?: (userId: string, jobId: string) => string | undefined;
}): void {
  /** The credential `id` of the user's, as it lives or as its history names it; undefined: neither. */
  const summaryOf = (userId: string, id: string): CredentialSummary | undefined => {
    const live = withLastUses({ grants: o.grants.list(userId), tokens: o.sessions.apiTokens(userId) }, o.uses.lastUses(userId));
    const g = live.grants.find((x) => x.id === id);
    if (g) return { id, kind: 'grant', userId, label: g.label, ...(g.holder ? { holder: g.holder } : {}), live: true, createdAt: g.createdAt, ...(g.lastUsedAt ? { lastUsedAt: g.lastUsedAt } : {}), ...(g.lastUsedFrom ? { lastUsedFrom: g.lastUsedFrom } : {}) };
    const t = live.tokens.find((x) => x.id === id);
    if (t) return { id, kind: 'api-token', userId, label: t.label, live: true, createdAt: t.startedAt, lastUsedAt: t.lastUsedAt, ...(t.lastUsedFrom ? { lastUsedFrom: t.lastUsedFrom } : {}) };
    const other = o.otherKeys(userId).find((k) => k.id === id);
    if (other) return other;
    // Not live (revoked, expired, replaced, or a grant's own API token): what its history says.
    const any = o.uses.list({ userId, id, limit: 1 })[0];
    if (!any) return undefined;
    const kind = otherKeyKindOf(id) ?? (any.credential.tokenId === id ? 'api-token' : 'grant');
    const made = kind === 'job-proxy-token' ? { at: o.jobStartedAt?.(userId, id.slice('jp-'.length)) } : o.uses.list({ userId, id, limit: 1, route: MADE[kind] })[0];
    const lastUse = o.uses.lastUses(userId).get(id);
    const label = any.credential.label;
    return {
      id, kind, userId, ...(label ? { label } : {}), ...(kind === 'api-token' && any.credential.grantId ? { grantId: any.credential.grantId } : {}), live: false,
      ...(made?.at ? { createdAt: made.at } : {}), ...(lastUse ? { lastUsedAt: lastUse.at, ...(lastUse.from ? { lastUsedFrom: lastUse.from } : {}) } : {}),
    };
  };

  app.get('/api/api-tokens/:id/usage', async (req): Promise<CredentialUsePage> => {
    const userId = userIdOf(req);
    if (userId === undefined) throw new HttpError(401, 'sign in to read the key history');
    const { id } = req.params as { id: string };
    const q = parseWith(credentialUsesQuery, req.query ?? {});
    const problem = credentialUseFilterProblem(q);
    if (problem) throw new HttpError(400, problem);
    const credential = summaryOf(userId, id);
    if (!credential) throw new HttpError(404, `no grant or API token ${id}, and no history of one`);
    const limit = q.limit ?? CREDENTIAL_USE_PAGE, older = q.cursor ? credentialUseCursor(q.cursor) : undefined;
    const uses = o.uses.list({
      userId, id, ...(q.route ? { route: q.route } : {}), ...(q.result ? { result: q.result } : {}), ...(q.since ? { since: q.since } : {}),
      ...(q.until ? { before: q.until } : {}), ...(older ? { olderThan: older } : {}), limit: limit + 1,
    });
    const page = uses.slice(0, limit), last = page[page.length - 1];
    return { credential, uses: page, ...(uses.length > limit && last ? { next: credentialUseCursorOf(last) } : {}) };
  });
}
