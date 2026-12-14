// The key history (issue #3407, design.md "The key history"): for each API token and grant, one entry per request made with
// it — allowed or refused, with the refusal's reason — and one per step of its life (minted, refreshed, edited, a reuse
// detected, revoked or ended). An entry names the credential by its id as it is listed and revoked, never by its value or
// its full hash; its owner is the user, its label the grant's or the token's. Append-only: only the retention sweep removes
// an entry. Each credential's last use (when and from where) is kept beside the entries, one row each. Pure.
import { createHash } from 'node:crypto';

/** A request made with the credential, or a step of its life. */
export const CREDENTIAL_USE_KINDS = ['request', 'lifecycle'] as const;
export type CredentialUseKind = typeof CREDENTIAL_USE_KINDS[number];
/** What came of it: `allowed` (an answer below 400, or a step of its life), or `refused` (an answer of 400 or above). */
export const CREDENTIAL_USE_OUTCOMES = ['allowed', 'refused'] as const;
export type CredentialUseOutcome = typeof CREDENTIAL_USE_OUTCOMES[number];
/** The `result` filter: the outcome of a request, or the steps of its life. */
export const CREDENTIAL_USE_RESULTS = ['allowed', 'refused', 'lifecycle'] as const;
export type CredentialUseResult = typeof CREDENTIAL_USE_RESULTS[number];

/** The credential an entry is of: an API token's id, its grant's id, or both; and its label. */
export interface CredentialRef { tokenId?: string; grantId?: string; label?: string }

/** One entry of the key history. */
export interface CredentialUse {
  id: string; at: string;
  /** The credential's owner: the user it acts for. */
  userId: string;
  credential: CredentialRef;
  kind: CredentialUseKind;
  /** A request's method, the route as registered, and the path asked (no query). */
  method?: string; route?: string; path?: string;
  /** The named action: a route's body field that names one of its actions, or a step of its life (`api_grant.refreshed`). */
  action?: string;
  /** What it acted on: the route's parameters and the body's ids, as `name=value`. */
  target?: string;
  status?: number; outcome: CredentialUseOutcome;
  /** Why it was refused: the answer's error. */
  reason?: string;
  /** Where it came from: the caller, as the sign-in limit counts callers. */
  from?: string;
}

/** A credential's last use: when, and from where. */
export interface CredentialLastUse { at: string; from?: string }

/** A query of one credential's history: each filter optional; given together, an entry must match each. */
export interface CredentialUseFilter {
  /** The route as registered, a path's start, or a named action. */
  route?: string;
  result?: CredentialUseResult;
  /** The time range: from `since`, before `until` (ISO times). */
  since?: string; until?: string;
}
export interface CredentialUseQuery extends CredentialUseFilter { cursor?: string; limit?: number }

/**
 * What a credential is: a grant, an API token (an exchanged one, a box token, a grant's), or another key of the user's
 * (part 2): the metrics token, a lane pool key (the one the hopper issued, or the install's), a signed webhook's secret;
 * and (part 3) a client target's machine key, and a job's proxy token.
 */
export const CREDENTIAL_KINDS = ['grant', 'api-token', 'metrics-token', 'lane-pool-key', 'signal-webhook', 'machine-key', 'job-proxy-token'] as const;
export type CredentialKind = typeof CREDENTIAL_KINDS[number];
/** A key that is no grant or API token. */
export type OtherKeyKind = Exclude<CredentialKind, 'grant' | 'api-token'>;

/** The id of another key starts with its kind's prefix; a grant's and an API token's ids have none. */
const KEY_PREFIXES: Record<OtherKeyKind, string> = { 'metrics-token': 'mt-', 'lane-pool-key': 'lpk-', 'signal-webhook': 'sw-', 'machine-key': 'mk-', 'job-proxy-token': 'jp-' };

/**
 * The id of another key: its kind's prefix and its own part. A key the hopper keeps hashed is named by the first 16 hex
 * digits of its SHA-256 (`keyHashPart`), never the whole hash; a signed webhook by its source's name; a machine key by
 * the first 16 hex digits of the SHA-256 of the machine key (its public half); a job's proxy token by its job's id: the
 * hopper derives the token from the job and keeps none.
 */
export const otherKeyId = (kind: OtherKeyKind, part: string): string => `${KEY_PREFIXES[kind]}${part}`;
/** The id of a job's proxy token (part 3): its job's id. Each token the job had (one for each lost-machine move) is one key. */
export const jobProxyKeyId = (jobId: string): string => otherKeyId('job-proxy-token', jobId);
/** The part of a key's SHA-256 (hex) its id holds. */
export const keyHashPart = (sha256Hex: string): string => sha256Hex.slice(0, 16);
/** The id of a client target's machine key (part 3): the start of the SHA-256 of the machine key, the public half of its link key. */
export const machineKeyId = (machineKey: string): string => otherKeyId('machine-key', keyHashPart(createHash('sha256').update(machineKey).digest('hex')));
/** The kind of another key, by its id; undefined: a grant's or an API token's id. */
export function otherKeyKindOf(id: string): OtherKeyKind | undefined {
  return (Object.keys(KEY_PREFIXES) as OtherKeyKind[]).find((k) => id.startsWith(KEY_PREFIXES[k]));
}

/** What a credential is, as its history page names it. */
export interface CredentialSummary {
  id: string; kind: CredentialKind; userId: string; label?: string; holder?: string; grantId?: string;
  /** Who made another key: who minted the metrics token, who made or set a signed webhook's secret. */
  madeBy?: string;
  /** Whether it still lives: a revoked or expired one keeps its history until the retention removes it. */
  live: boolean;
  createdAt?: string; lastUsedAt?: string; lastUsedFrom?: string;
}
export interface CredentialUsePage { credential: CredentialSummary; uses: CredentialUse[]; next?: string }

/** The store's query: the user's entries of the credential `id` (its token id or its grant id), older than a cursor. */
export interface CredentialUseListQuery extends Omit<CredentialUseFilter, 'until'> {
  userId: string; id: string; before?: string; olderThan?: { at: string; id: string }; limit: number;
}

export interface CredentialUseRepository {
  /** Keeps a new entry; a request also becomes the last use of its token and its grant. The only write of an entry. */
  add(u: CredentialUse): void;
  /** The entries the query keeps, newest first. */
  list(q: CredentialUseListQuery): CredentialUse[];
  /** The last use of each of the user's credentials, by token id and grant id. */
  lastUses(userId: string): Map<string, CredentialLastUse>;
  /** The user whose credential `tokenId` is, as its history names it; undefined: no entry names it. */
  ownerOf(tokenId: string): string | undefined;
  /** Removes each entry, and each last use, from before `before`: the retention sweep, the only removal. Answers how many entries. */
  prune(before: string): number;
  /** The retention in days the admin set (an instance setting); undefined: never set, the default applies. */
  retentionDays(): number | undefined;
  setRetentionDays(days: number): void;
}

export const CREDENTIAL_USE_PAGE = 50;
export const CREDENTIAL_USE_PAGE_MAX = 200;
/** How many days an entry is kept unless the admin says (Users & access → API tokens), and the bounds. */
export const CREDENTIAL_USE_RETENTION = { default: 90, min: 1, max: 3650 } as const;
/** The retention sweep runs at most this often. */
export const CREDENTIAL_USE_SWEEP_MS = 3_600_000;

/** The cursor of the page after `u`: its time and id. */
export const credentialUseCursorOf = (u: Pick<CredentialUse, 'at' | 'id'>): string => `${u.at}|${u.id}`;

/** A cursor read back; undefined when it is not one. */
export function credentialUseCursor(cursor: string): { at: string; id: string } | undefined {
  const bar = cursor.indexOf('|');
  if (bar < 1 || bar === cursor.length - 1 || Number.isNaN(Date.parse(cursor.slice(0, bar)))) return undefined;
  return { at: cursor.slice(0, bar), id: cursor.slice(bar + 1) };
}

/** Why the query cannot be read: a time that is no time, a cursor that is none. */
export function credentialUseFilterProblem(q: CredentialUseQuery): string | undefined {
  for (const k of ['since', 'until'] as const) if (q[k] !== undefined && Number.isNaN(Date.parse(q[k]))) return `${k} is an ISO time`;
  if (q.cursor !== undefined && !credentialUseCursor(q.cursor)) return 'cursor is the next of a page';
  return undefined;
}

/** The time before which an entry is past the retention. */
export const credentialUseRetentionCut = (days: number, now: Date): string => new Date(now.getTime() - days * 86_400_000).toISOString();

/** The outcome of an answer's status. */
export const outcomeOf = (status: number): CredentialUseOutcome => (status >= 400 ? 'refused' : 'allowed');

const MASKS: readonly [RegExp, string][] = [
  // A token the hopper mints: an API, refresh, device, lane pool or proxy token, by its prefix.
  [/hopper_[a-z]{2,8}_[A-Za-z0-9_-]+/g, 'hopper_…'],
  // An Authorization value.
  [/\b(Bearer|DPoP)\s+\S+/gi, '$1 …'],
  // A long hex or base64url run: a hash, or a secret with no prefix. An id as listed (16 hex digits) stays.
  [/\b[0-9a-f]{32,}\b/gi, '…'],
  [/[A-Za-z0-9_-]{48,}/g, '…'],
];

/** The text with every secret it may hold masked: what an entry keeps of a path, a target or a reason, at most `most` characters. */
export function maskSecrets(text: string, most = 300): string {
  let out = text;
  for (const [re, by] of MASKS) out = out.replace(re, by);
  return out.length > most ? `${out.slice(0, most - 1)}…` : out;
}

/** The body fields that name what a request acted on. */
const TARGET_FIELDS = ['id', 'jobId', 'job', 'number', 'repo', 'source', 'name', 'question', 'key', 'template'] as const;

/** What a request acted on: its route parameters, then the body's ids, as `name=value`, masked; undefined: none. */
export function targetOf(params: unknown, body: unknown): string | undefined {
  const parts: string[] = [];
  const add = (k: string, v: unknown): void => {
    if (typeof v === 'string' && v !== '') parts.push(`${k}=${v}`);
    else if (typeof v === 'number') parts.push(`${k}=${v}`);
  };
  if (params && typeof params === 'object') for (const [k, v] of Object.entries(params)) add(k, v);
  if (body && typeof body === 'object' && !Array.isArray(body)) for (const k of TARGET_FIELDS) add(k, (body as Record<string, unknown>)[k]);
  return parts.length ? maskSecrets(parts.join(' '), 200) : undefined;
}
