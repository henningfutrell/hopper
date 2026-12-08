// Grant edits (issue #3312, src/domain/grant-edits.ts), pure: which fields an edit changes, and the ceiling an edit's
// caller sets — a person's role, and for an API token its box flag and its own grant's scopes and limits.
import { describe, expect, it } from 'vitest';
import { DEFAULT_GRANT_EDITS, ceilingRefusal, changedFields, limitsWithin, scopeWithin } from '../../src/domain/grant-edits.ts';

const known = ['jobs:approve', 'jobs:cancel', 'jobs:read', 'queue:read', 'sources:intake', 'sources:intake.approve', 'sources:read'];

describe('grant edits', () => {
  it('a person may edit every field by default; an API token may not', () => {
    expect(DEFAULT_GRANT_EDITS).toEqual({ on: true, apiTokens: false, fields: ['scopes', 'role', 'box', 'limits'] });
  });

  it('names the fields that changed, scopes and limits in their one form', () => {
    const p = { role: 'operator' as const, scopes: ['*:read'], box: false };
    expect(changedFields(p, { ...p })).toEqual([]);
    expect(changedFields(p, { ...p, scopes: ['*:read', 'jobs:cancel'], role: 'viewer' })).toEqual(['scopes', 'role']);
    expect(changedFields(p, { ...p, box: true, limits: { repos: ['acme/app'] } })).toEqual(['box', 'limits']);
  });

  it('a scope pattern is within held scopes when they cover it, or every route scope it covers', () => {
    expect(scopeWithin(['*:read'], 'jobs:read', known)).toBe(true);
    expect(scopeWithin(['jobs:*'], 'jobs:cancel', known)).toBe(true);
    expect(scopeWithin(['jobs:read', 'queue:read', 'sources:read'], '*:read', known)).toBe(true);
    expect(scopeWithin(['jobs:read'], '*:read', known)).toBe(false);
    expect(scopeWithin(['sources:intake.approve'], 'sources:intake', known)).toBe(false);
    expect(scopeWithin(['sources:intake'], 'sources:intake.approve', known)).toBe(true);
    expect(scopeWithin(['*:read'], '*', known)).toBe(false);
  });

  it('limits are within held limits when each held list is named, with no entry outside it', () => {
    expect(limitsWithin(undefined, undefined)).toBe(true);
    expect(limitsWithin(undefined, { repos: ['acme/app'] })).toBe(true);
    expect(limitsWithin({ repos: ['acme/app', 'acme/api'] }, { repos: ['acme/app'] })).toBe(true);
    expect(limitsWithin({ repos: ['acme/app'] }, { repos: ['acme/other'] })).toBe(false);
    expect(limitsWithin({ repos: ['acme/app'] }, undefined)).toBe(false);
    expect(limitsWithin({ repos: ['acme/app'] }, { sources: ['manual'] })).toBe(false);
    expect(limitsWithin({ sources: ['manual'] }, { sources: ['manual'], repos: ['acme/x'] })).toBe(true);
  });

  it('a person may give at most their role; an API token at most its own grant', () => {
    const next = { role: 'operator' as const, scopes: ['jobs:cancel'], box: true, limits: { repos: ['acme/app'] } };
    expect(ceilingRefusal({ role: 'admin', apiToken: false, box: false }, next, known)).toBeUndefined();
    expect(ceilingRefusal({ role: 'viewer', apiToken: false, box: false }, next, known)).toMatch(/above its editor/);
    expect(ceilingRefusal({ role: 'admin', apiToken: true, box: false }, next, known)).toMatch(/box/);
    const own = (scopes: string[], limits?: { repos?: string[] }) => ({ role: 'admin' as const, apiToken: true, box: true, grant: { scopes, ...(limits ? { limits } : {}) } });
    expect(ceilingRefusal(own(['jobs:*']), next, known)).toBeUndefined();
    expect(ceilingRefusal(own(['*:read']), next, known)).toMatch(/beyond its own grant's: jobs:cancel/);
    expect(ceilingRefusal(own(['jobs:*'], { repos: ['acme/api'] }), next, known)).toMatch(/limits/);
    expect(ceilingRefusal(own(['jobs:*'], { repos: ['acme/app'] }), next, known)).toBeUndefined();
    // An exchanged API token has no grant: its role and box flag bound it.
    expect(ceilingRefusal({ role: 'admin', apiToken: true, box: true }, next, known)).toBeUndefined();
  });
});
