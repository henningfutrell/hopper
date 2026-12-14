// The metrics token (issue #3076 part 4, design.md "Usage pull, part 4"): one read-only token of a user's, which a scraper sends
// as `Authorization: Bearer hopper_mt_…` to read the usage metrics (`GET /api/usage/metrics`) and nothing else, with no session
// that ends. An admin mints it in Settings → Usage pull; the answer that mints it is the only place its value shows. Only its
// hash is kept (the user's settings record `usageMetricsToken`), with when it was minted and by whom. A new one replaces the
// old; a revoke removes it. Pure, but for the random bytes of a new token.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { keyHashPart, otherKeyId } from './credential-uses.ts';

export const METRICS_TOKEN_PREFIX = 'hopper_mt_';

/** The kept record: the token's hash (SHA-256, hex), never the token. */
export interface UsageMetricsTokenRecord { hash: string; mintedAt: string; by: string }

/** What a read shows of it: never the hash. */
export interface UsageMetricsTokenView { token: { mintedAt: string; by: string } | null }

export const hashMetricsToken = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

/** The metrics token's id in the key history (issue #3407 part 2), from its kept hash: never the hash itself. */
export const metricsTokenId = (hash: string): string => otherKeyId('metrics-token', keyHashPart(hash));

/** A new token and the record to keep for it. */
export function mintMetricsToken(at: string, by: string): { token: string; record: UsageMetricsTokenRecord } {
  const token = `${METRICS_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  return { token, record: { hash: hashMetricsToken(token), mintedAt: at, by } };
}

/** The metrics token in `Authorization: Bearer …`, or undefined: another scheme or token. */
export function metricsTokenIn(headers: IncomingHttpHeaders): string | undefined {
  const a = headers.authorization;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(typeof a === 'string' ? a : '');
  return m?.[1]?.startsWith(METRICS_TOKEN_PREFIX) ? m[1] : undefined;
}

/** Whether the token is the one the record keeps; a compare in constant time. */
export function metricsTokenMatches(record: UsageMetricsTokenRecord | undefined, token: string): boolean {
  if (record === undefined || !/^[0-9a-f]{64}$/.test(record.hash)) return false;
  return timingSafeEqual(Buffer.from(hashMetricsToken(token), 'hex'), Buffer.from(record.hash, 'hex'));
}

/** A stored record, or undefined when it is of another shape. */
export function metricsTokenRecordOf(stored: unknown): UsageMetricsTokenRecord | undefined {
  const s = stored as Partial<UsageMetricsTokenRecord> | undefined;
  return typeof s?.hash === 'string' && typeof s.mintedAt === 'string' && typeof s.by === 'string' ? { hash: s.hash, mintedAt: s.mintedAt, by: s.by } : undefined;
}

export const metricsTokenView = (r: UsageMetricsTokenRecord | undefined): UsageMetricsTokenView => ({ token: r ? { mintedAt: r.mintedAt, by: r.by } : null });
