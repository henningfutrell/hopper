// Grants and API tokens on Users & access → API tokens (issues #718, #881): what each listed grant and token says, the roles a
// person may mint one with, and the scopes a person ticks (issue #909): every scope of the registry is a box, a preset
// ticks its boxes, and a wildcard a preset holds (`*:read`, `*`) stays one until a box it ticks is cleared. The tokens
// themselves are shown once, right after the mint; the list never holds them.
import type { ApiGrantView, ApiTokenView, CredentialSummary, CredentialUse, DeviceGrantView, GrantLimits, ScopePermission, ScopeRegistry, UiRole } from './wire.ts';

const ROLES: readonly UiRole[] = ['viewer', 'operator', 'admin'];

/** A date and time in the viewer's own form. */
const when = (iso: string): string => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/** The roles a person with `role` may give a grant: theirs and the ones below it. */
export const mintableRoles = (role: UiRole | undefined): UiRole[] => (role ? ROLES.slice(0, ROLES.indexOf(role) + 1) : []);

/** An exchanged token's line: its role, whether it is a box token (issue #795), when it ends, and when it was last used. */
export const apiTokenLine = (t: ApiTokenView): string =>
  `${t.role}${t.box ? ' · box token' : ''} · ends ${when(t.expiresAt)}${t.lastUsedAt === t.startedAt ? ' · not used yet' : ` · last used ${when(t.lastUsedAt)}${t.lastUsedFrom ? ` from ${t.lastUsedFrom}` : ''}`}`;

/** What a grant's limits say (issue #892, "Grant limits"), as parts of a line: none when it has none. */
export const limitsParts = (l: GrantLimits | undefined): string[] => [
  ...(l?.repos?.length ? [`only ${l.repos.join(', ')}`] : []), ...(l?.sources?.length ? [`only the job sources ${l.sources.join(', ')}`] : []),
];

/** The limits a person typed (issue #892): repositories and job sources, each list by commas or spaces; none when both are empty. */
export function typedLimits(repos: string, sources: string): GrantLimits | undefined {
  const list = (s: string): string[] => s.split(/[\s,]+/).filter(Boolean);
  const r = list(repos);
  const src = list(sources);
  return r.length || src.length ? { ...(r.length ? { repos: r } : {}), ...(src.length ? { sources: src } : {}) } : undefined;
}

/**
 * A grant's line (issue #881): its role, box flag, whether it is bound to its agent's key (issue #892), its limits (issue
 * #892), when it was made, when it was last used and from where, and when it ends.
 */
export const grantLine = (g: ApiGrantView): string => [
  g.role, ...(g.box ? ['box'] : []), ...(g.jkt ? ['bound to its agent\'s key'] : []), ...limitsParts(g.limits), `made ${when(g.createdAt)}`,
  g.lastUsedAt === undefined ? 'not used yet' : `last used ${when(g.lastUsedAt)}${g.lastUsedFrom ? ` from ${g.lastUsedFrom}` : ''}`,
  g.endsAt === null ? 'no fixed end' : `ends ${when(g.endsAt)}`,
].join(' · ');

/**
 * Whether the pattern covers the scope: `<area>:<act>`, `<area>:*`, `*:<act>` or `*`; a route's scope covers each of its
 * actions' (`vault:edit` covers `vault:edit.approve-template`). The same rule as the server's
 * (src/domain/token-scopes.ts), which the UI may not import at runtime.
 */
const covers = (pattern: string, scope: string): boolean => {
  if (pattern === '*') return true;
  const [area, act] = pattern.split(':');
  const [needArea, needAct = ''] = scope.split(':');
  return (area === '*' || area === needArea) && (act === '*' || act === needAct || needAct.startsWith(`${act}.`));
};

/** Whether the patterns cover the scope: its box is ticked. */
export const scopeTicked = (patterns: readonly string[], scope: string): boolean => patterns.some((p) => covers(p, scope));

/** Every permission of the registry, in its sections' order. */
export const permissionsOf = (registry: ScopeRegistry): ScopePermission[] => registry.sections.flatMap((s) => s.permissions);

/**
 * The patterns after a person ticks or clears one scope's box. A tick adds the scope, in place of the scopes it covers
 * (a route's scope, of its actions'). A clear takes it out, with the scopes it covers; a wildcard or route scope that
 * covered it gives way to the registry's scopes it covered, less the cleared one and those that cover it.
 */
export function toggleScope(patterns: readonly string[], scope: string, on: boolean, known: readonly string[]): string[] {
  if (on) return scopeTicked(patterns, scope) ? [...patterns] : [...patterns.filter((p) => !covers(scope, p)), scope];
  const kept = [...new Set(patterns.flatMap((p) => (!covers(p, scope) ? [p] : known.filter((k) => covers(p, k) && !covers(k, scope)))))]
    .filter((p) => !covers(scope, p));
  return kept.filter((p) => !kept.some((q) => q !== p && covers(q, p)));
}

/**
 * The ticked permissions that are box actions: with any, the grant is a box grant (issue #795). An action's is named
 * only when its route's scope is not ticked as well.
 */
export const boxPermissions = (patterns: readonly string[], registry: ScopeRegistry): ScopePermission[] =>
  permissionsOf(registry).filter((p) => p.box && scopeTicked(patterns, p.scope) && !(p.parent !== undefined && scopeTicked(patterns, p.parent)));

/** The preset the patterns are, as a set, or undefined. */
export const presetOfScopes = (patterns: readonly string[], registry: ScopeRegistry): string | undefined =>
  registry.presets.find((p) => p.scopes.length === patterns.length && p.scopes.every((s) => patterns.includes(s)))?.id;

/** The user code a link to Users & access → API tokens holds (issue #892): `#users-access/api-tokens/BCDF-GHJK` → `BCDF-GHJK`; '' when none. */
export const deviceCodeOfHash = (hash: string): string => decodeURIComponent(hash.replace(/^#/, '').split('/')[2] ?? '');

/**
 * What a device grant request asks for (issue #892), in one line: its role (`as`, the person's, when it names none), box,
 * preset, scopes, limits, how long it lives, who asked and when the request ends. Box: named, or its preset's.
 */
export function deviceAskLine(v: DeviceGrantView, as: UiRole | undefined, registry?: ScopeRegistry): string {
  const box = v.ask.box ?? registry?.presets.find((p) => p.id === v.ask.preset)?.box ?? false;
  return [
    v.ask.role ?? `${as ?? 'your role'} (your role)`, ...(box ? ['box'] : []), ...(v.ask.jkt ? ['bound to the asking agent\'s key'] : []), ...(v.ask.preset ? [`preset ${v.ask.preset}`] : []),
    ...(v.ask.scopes?.length ? [`scopes ${v.ask.scopes.join(' ')}`] : []), ...limitsParts(v.ask.limits),
    v.ask.days === null ? 'no fixed end' : `lives ${v.ask.days ?? 90} days at most`, `asked from ${v.from}`, `request ends ${when(v.expiresAt)}`,
  ].join(' · ');
}

/** A grant's permissions as the edit form holds them (issue #3312). */
export interface GrantDraft { role: UiRole; scopes: string[]; box: boolean; limits?: GrantLimits }

/**
 * The body of an edit of the grant `g` to `next` (issue #3312): `update` with only the fields that changed — the scopes
 * whole, the limits both lists (an empty one ends that limit) —, or undefined when nothing changed.
 */
export function grantEditBody(g: ApiGrantView, next: GrantDraft): Record<string, unknown> | undefined {
  const same = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort());
  const limitsSame = same(g.limits?.repos, next.limits?.repos) && same(g.limits?.sources, next.limits?.sources);
  const body = {
    ...(same(g.scopes, next.scopes) ? {} : { scopes: next.scopes }), ...(g.role === next.role ? {} : { role: next.role }), ...(g.box === next.box ? {} : { box: next.box }),
    ...(limitsSame ? {} : { limits: { repos: next.limits?.repos ?? [], sources: next.limits?.sources ?? [] } }),
  };
  return Object.keys(body).length ? { action: 'update', id: g.id, ...body } : undefined;
}

/** The key history's filters (issue #3407), as typed: a route, path or action, a result, and a time range. */
export type KeyHistoryFilters = Record<'route' | 'result' | 'since' | 'until', string>;
export const NO_KEY_HISTORY_FILTERS: KeyHistoryFilters = { route: '', result: '', since: '', until: '' };

/** The query of `GET /api/api-tokens/:id/usage`: each filter given, its times as ISO, and the cursor of the next page. */
export function keyHistoryQuery(f: KeyHistoryFilters, cursor?: string): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) {
    const t = v.trim();
    if (t) q.set(k, (k === 'since' || k === 'until') && !Number.isNaN(Date.parse(t)) ? new Date(t).toISOString() : t);
  }
  if (cursor) q.set('cursor', cursor);
  const s = q.toString();
  return s ? `?${s}` : '';
}

const STEPS: Record<string, string> = {
  'api_grant.minted': 'grant minted', 'api_grant.refreshed': 'refreshed: a new API token', 'api_grant.updated': 'grant edited', 'api_grant.reuse_detected': 'a spent refresh token sent again',
  'api_grant.revoked': 'grant ended', 'api_token.minted': 'API token issued', 'api_token.ended': 'API token ended',
  'metrics_token.minted': 'metrics token minted', 'metrics_token.revoked': 'metrics token revoked', 'lane_pool_key.issued': 'lane pool key issued',
  'lane_pool_key.revoked': 'lane pool key revoked', 'signal_webhook.secret_made': 'signing secret made', 'signal_webhook.secret_set': 'signing secret set',
  'signal_webhook.secret_removed': 'signing secret removed', 'machine_key.joined': 'machine joined',
};

/** What each kind of key is called (issue #3407 part 2). */
export const KEY_KINDS: Record<CredentialSummary['kind'], string> = {
  grant: 'Grant', 'api-token': 'API token', 'metrics-token': 'Metrics token', 'lane-pool-key': 'Lane pool key', 'signal-webhook': 'Signed webhook',
  'machine-key': 'Machine key', 'job-proxy-token': 'Job proxy token',
};

/**
 * A key's id as the list names it: a grant's or a token's 16 hex digits, or another key's (`mt-`, `lpk-`, `mk-` and 16 hex
 * digits, `sw-` and its source, `jp-` and its job's id).
 */
export const isKeyId = (id: string): boolean => /^(?:(?:mt-|lpk-|mk-)?[0-9a-f]{16}|sw-[A-Za-z0-9._-]{1,100}|jp-[A-Za-z0-9_-]{1,200})$/.test(id);

/** Another key's line: when it was made and by whom, and when and from where it was last used. */
export const otherKeyLine = (k: CredentialSummary): string => [
  KEY_KINDS[k.kind].toLowerCase(), ...(k.createdAt ? [`made ${when(k.createdAt)}${k.madeBy ? ` by ${k.madeBy}` : ''}`] : []),
  k.lastUsedAt ? `last used ${when(k.lastUsedAt)}${k.lastUsedFrom ? ` from ${k.lastUsedFrom}` : ''}` : 'not used yet',
].join(' · ');

/** What an entry of the key history did: a request's method, path and named action, or a step of the key's life. */
export const keyUseWhat = (u: CredentialUse): string => (u.kind === 'lifecycle'
  ? STEPS[u.action ?? ''] ?? u.action ?? 'a step of its life'
  : `${u.method ?? ''} ${u.path ?? u.route ?? ''}${u.action ? ` (${u.action})` : ''}`.trim());

/** What came of it: a request's status and outcome, and the reason of a refusal or of an end. */
export const keyUseResult = (u: CredentialUse): string =>
  [u.kind === 'request' ? `${u.status ?? ''} ${u.outcome}`.trim() : u.outcome === 'refused' ? 'refused' : '', u.reason ?? ''].filter(Boolean).join(' · ');
