// Grant edits (issue #3312, design.md "Editing a grant"): a person changes the permissions of a live grant they own — its
// scopes, role, box flag and limits — in place. The grant keeps its id, its refresh token, its API tokens and its key
// binding; the change applies to the next request of each of its tokens. What the result may be is bounded as a mint
// is, and, when the caller is itself an API token, by that token's own grant. Pure.
import { roleAllows, type UiRole } from './sign-in.ts';
import type { GrantLimits } from './grant-limits.ts';
import { scopeAllows } from './token-scopes.ts';

/** The fields of a grant an edit may change. */
export const GRANT_EDIT_FIELDS = ['scopes', 'role', 'box', 'limits'] as const;
export type GrantEditField = typeof GRANT_EDIT_FIELDS[number];

/**
 * The admin's knobs (an instance setting): whether a live grant may be edited at all (`on`), whether an API token may edit
 * one (`apiTokens`), and which fields an edit may change (`fields`).
 */
export interface GrantEditSettings { on: boolean; apiTokens: boolean; fields: GrantEditField[] }

/** A person may edit every field of their own grant; an API token may edit none: as it may not mint one. */
export const DEFAULT_GRANT_EDITS: GrantEditSettings = { on: true, apiTokens: false, fields: [...GRANT_EDIT_FIELDS] };

/** A grant's permissions: what an edit changes, and what `api_grant.updated` records before and after. */
export interface GrantPermissions { role: UiRole; scopes: string[]; box: boolean; limits?: GrantLimits }

/** Which fields differ between two permissions; none: no change. Scopes and limits are compared in their one form. */
export function changedFields(a: GrantPermissions, b: GrantPermissions): GrantEditField[] {
  const same = (x: unknown, y: unknown): boolean => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
  return GRANT_EDIT_FIELDS.filter((f) => !same(a[f], b[f]));
}

/**
 * Whether the scope pattern `pattern` gives nothing beyond `held`: `held` covers it whole, or covers every route scope
 * (`known`) it covers. A pattern that covers none of `known` gives nothing.
 */
export function scopeWithin(held: readonly string[], pattern: string, known: readonly string[]): boolean {
  if (scopeAllows(held, pattern)) return true;
  return known.filter((k) => scopeAllows([pattern], k)).every((k) => scopeAllows(held, k));
}

/**
 * Whether the limits `l` act on nothing beyond `held`: each list `held` names, `l` names too, with no entry outside it.
 * No limits held: any limits are within.
 */
export function limitsWithin(held: GrantLimits | undefined, l: GrantLimits | undefined): boolean {
  return (['repos', 'sources'] as const).every((k) => {
    const h = held?.[k];
    if (!h?.length) return true;
    const mine = l?.[k];
    return mine !== undefined && mine.length > 0 && mine.every((x) => h.includes(x));
  });
}

/** The caller an edit is bounded by: its role, and, for an API token, its box flag and, for a grant's, its scopes and limits. */
export interface GrantEditor { role: UiRole; apiToken: boolean; box: boolean; grant?: { scopes: string[]; limits?: GrantLimits } }

/** Why the edited permissions `next` go beyond what `by` may give (a 403), or undefined: they do not. */
export function ceilingRefusal(by: GrantEditor, next: GrantPermissions, known: readonly string[]): string | undefined {
  if (!roleAllows(by.role, next.role)) return `a grant may not act above its editor: ${next.role} is above ${by.role}`;
  if (!by.apiToken) return undefined;
  if (next.box && !by.box) return 'an API token that is no box token may not make a grant a box grant';
  if (!by.grant) return undefined;
  const over = next.scopes.filter((p) => !scopeWithin(by.grant!.scopes, p, known));
  if (over.length) return `an API token may not give a grant scopes beyond its own grant's: ${over.join(' ')}`;
  return limitsWithin(by.grant.limits, next.limits) ? undefined : 'an API token may not widen a grant\'s limits past its own grant\'s';
}
