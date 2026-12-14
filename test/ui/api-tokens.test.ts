// Grants and API tokens in the UI (ui/src/model/api-tokens.ts, issues #718, #881), pure: the roles a person may give a
// grant — theirs and the ones below —, the line each listed grant and exchanged token shows, and the scopes a person
// ticks (issue #909): a box per scope of the registry, a preset's wildcards, and a box grant when a box action is ticked.
import { describe, expect, it } from 'vitest';
import { apiTokenLine, boxPermissions, deviceAskLine, deviceCodeOfHash, grantEditBody, grantLine, isKeyId, keyHistoryQuery, keyUseResult, keyUseWhat, mintableRoles, NO_KEY_HISTORY_FILTERS, otherKeyLine, presetOfScopes, scopeTicked, toggleScope, typedLimits } from '../../ui/src/model/api-tokens.ts';
import type { ScopeRegistry } from '../../ui/src/model/wire.ts';

const permission = (scope: string, box = false, parent?: string) => ({ scope, description: scope, routes: [], role: 'viewer' as const, box, ...(parent ? { parent } : {}) });
const registry: ScopeRegistry = {
  sections: [
    { id: 'jobs', title: 'Jobs', description: '', permissions: [permission('jobs:approve', true), permission('jobs:cancel'), permission('jobs:read')] },
    { id: 'intake', title: 'Intake', description: '', permissions: [permission('sources:intake', true), permission('sources:intake.approve', true, 'sources:intake'), permission('sources:intake.assign', true, 'sources:intake'), permission('sources:read')] },
  ],
  presets: [
    { id: 'read-only', label: 'Read only', description: '', scopes: ['*:read'], box: false },
    { id: 'agent-intake', label: 'Agent', description: '', scopes: ['*:read', 'sources:intake'], box: true },
  ],
};
const known = ['jobs:approve', 'jobs:cancel', 'jobs:read', 'sources:intake', 'sources:intake.approve', 'sources:intake.assign', 'sources:read'];

describe('API tokens model', () => {
  it('a person gives a grant their role or a lower one', () => {
    expect(mintableRoles('admin')).toEqual(['viewer', 'operator', 'admin']);
    expect(mintableRoles('operator')).toEqual(['viewer', 'operator']);
    expect(mintableRoles('viewer')).toEqual(['viewer']);
    expect(mintableRoles(undefined)).toEqual([]);
  });

  it('an exchanged token\'s line says its role, its end, and whether it was used', () => {
    const t = { id: '0123456789abcdef', label: 'Grok Bot', role: 'operator' as const, box: false, startedAt: '2026-10-10T10:00:00Z', expiresAt: '2026-10-10T10:15:00Z', lastUsedAt: '2026-10-10T10:00:00Z' };
    expect(apiTokenLine(t)).toMatch(/^operator · ends .+ · not used yet$/);
    expect(apiTokenLine({ ...t, lastUsedAt: '2026-10-10T10:05:00Z' })).toMatch(/^operator · ends .+ · last used .+$/);
    // Issue #795: a box token says so; it alone may do box actions.
    expect(apiTokenLine({ ...t, box: true })).toMatch(/^operator · box token · ends .+ · not used yet$/);
  });

  it('a grant\'s line says its role, box flag, when it was made and used, from where, and its end', () => {
    const g = { id: '0123456789abcdef', label: 'Grok Bot', holder: 'grok-bot', role: 'operator' as const, box: true, scopes: ['*:read'], createdAt: '2026-10-10T10:00:00Z', endsAt: '2027-01-08T10:00:00Z', idleEndsAt: '2026-11-09T10:00:00Z' };
    expect(grantLine(g)).toMatch(/^operator · box · made .+ · not used yet · ends .+$/);
    expect(grantLine({ ...g, jkt: 'k'.repeat(43) })).toMatch(/^operator · box · bound to its agent's key · made /);
    // Issue #892: a limited grant says what it acts on.
    expect(grantLine({ ...g, limits: { repos: ['acme/app', 'acme/api'], sources: ['github'] } })).toMatch(/^operator · box · only acme\/app, acme\/api · only the job sources github · made /);
    expect(grantLine({ ...g, box: false, lastUsedAt: '2026-10-11T10:00:00Z', lastUsedFrom: '10.0.0.2', endsAt: null })).toMatch(/^operator · made .+ · last used .+ from 10\.0\.0\.2 · no fixed end$/);
  });

  it('a box is ticked when a pattern covers its scope', () => {
    expect(scopeTicked(['*:read'], 'jobs:read')).toBe(true);
    expect(scopeTicked(['*:read'], 'jobs:cancel')).toBe(false);
    expect(scopeTicked(['jobs:*'], 'jobs:cancel')).toBe(true);
    expect(scopeTicked(['*'], 'sources:intake')).toBe(true);
    expect(scopeTicked([], 'jobs:read')).toBe(false);
  });

  it('a tick adds the scope; a clear under a wildcard keeps the rest the wildcard covered', () => {
    expect(toggleScope(['*:read'], 'sources:intake', true, known)).toEqual(['*:read', 'sources:intake']);
    expect(toggleScope(['*:read'], 'jobs:read', true, known)).toEqual(['*:read']);
    expect(toggleScope(['*:read', 'sources:intake'], 'sources:intake', false, known)).toEqual(['*:read']);
    expect(toggleScope(['*:read', 'sources:intake'], 'jobs:read', false, known)).toEqual(['sources:read', 'sources:intake']);
    expect(toggleScope(['*'], 'jobs:approve', false, known)).toEqual(['jobs:cancel', 'jobs:read', 'sources:intake', 'sources:read']);
  });

  it('an action\'s box is ticked by its route\'s; a clear of one action keeps the others (issue #909)', () => {
    expect(scopeTicked(['sources:intake'], 'sources:intake.approve')).toBe(true);
    expect(scopeTicked(['sources:intake.approve'], 'sources:intake')).toBe(false);
    expect(toggleScope(['*:read'], 'sources:intake.approve', true, known)).toEqual(['*:read', 'sources:intake.approve']);
    expect(toggleScope(['sources:intake.approve'], 'sources:intake', true, known)).toEqual(['sources:intake']);
    expect(toggleScope(['sources:intake'], 'sources:intake.assign', false, known)).toEqual(['sources:intake.approve']);
    expect(toggleScope(['sources:intake', 'sources:intake.approve'], 'sources:intake', false, known)).toEqual([]);
    expect(boxPermissions(['sources:intake'], registry).map((p) => p.scope)).toEqual(['sources:intake']);
    expect(boxPermissions(['sources:intake.approve'], registry).map((p) => p.scope)).toEqual(['sources:intake.approve']);
  });

  it('a ticked box action makes it a box grant, and a preset is named while its scopes stand as they are', () => {
    expect(boxPermissions(['*:read'], registry)).toEqual([]);
    expect(boxPermissions(['*:read', 'sources:intake'], registry).map((p) => p.scope)).toEqual(['sources:intake']);
    expect(presetOfScopes(['sources:intake', '*:read'], registry)).toBe('agent-intake');
    expect(presetOfScopes(['*:read', 'jobs:cancel'], registry)).toBeUndefined();
  });

  it('a device grant request\'s line says what it asks for and who asked; a link holds its user code (issue #892)', () => {
    const v = { userCode: 'BCDF-GHJK', ask: { label: 'Grok Bot', preset: 'agent-intake' }, from: '203.0.113.5', createdAt: '2026-10-16T10:00:00Z', expiresAt: '2026-10-16T10:10:00Z' };
    const line = deviceAskLine(v, 'operator', registry);
    expect(line).toMatch(/^operator \(your role\) · box · preset agent-intake · lives 90 days at most · asked from 203\.0\.113\.5 · request ends /);
    expect(deviceAskLine({ ...v, ask: { label: 'x', role: 'viewer', scopes: ['*:read'], days: null } }, 'admin')).toMatch(/^viewer · scopes \*:read · no fixed end · /);
    expect(deviceAskLine({ ...v, ask: { label: 'x', role: 'viewer', scopes: ['*:read'], jkt: 'k'.repeat(43) } }, 'admin')).toMatch(/^viewer · bound to the asking agent's key · scopes /);
    expect(deviceAskLine({ ...v, ask: { label: 'x', role: 'viewer', scopes: ['*:read'], limits: { repos: ['acme/app'] } } }, 'admin')).toMatch(/^viewer · scopes \*:read · only acme\/app · /);
    expect(deviceCodeOfHash('#users-access/api-tokens/BCDF-GHJK')).toBe('BCDF-GHJK');
    expect(deviceCodeOfHash('#users-access/api-tokens')).toBe('');
  });

  it('the limits a person types: repositories and job sources, by commas or spaces (issue #892)', () => {
    expect(typedLimits('acme/app, acme/api  acme/x', '')).toEqual({ repos: ['acme/app', 'acme/api', 'acme/x'] });
    expect(typedLimits('', 'github,manual')).toEqual({ sources: ['github', 'manual'] });
    expect(typedLimits(' ', ' , ')).toBeUndefined();
  });

  it('an edit sends only what changed: the scopes whole, the limits both lists; nothing changed, nothing to send (issue #3312)', () => {
    const g = { id: '0123456789abcdef', label: 'Grok Bot', role: 'operator' as const, box: false, scopes: ['*:read', 'jobs:cancel'], createdAt: '2026-10-10T10:00:00Z', endsAt: null, idleEndsAt: '2026-11-09T10:00:00Z', limits: { repos: ['acme/app'] } };
    const same = { role: g.role, scopes: ['jobs:cancel', '*:read'], box: false, limits: { repos: ['acme/app'] } };
    expect(grantEditBody(g, same)).toBeUndefined();
    expect(grantEditBody(g, { ...same, scopes: ['*:read'] })).toEqual({ action: 'update', id: g.id, scopes: ['*:read'] });
    expect(grantEditBody(g, { ...same, role: 'viewer', box: true })).toEqual({ action: 'update', id: g.id, role: 'viewer', box: true });
    expect(grantEditBody(g, { role: g.role, scopes: g.scopes, box: false })).toEqual({ action: 'update', id: g.id, limits: { repos: [], sources: [] } });
    expect(grantEditBody(g, { ...same, limits: { sources: ['manual'] } })).toEqual({ action: 'update', id: g.id, limits: { repos: [], sources: ['manual'] } });
  });
});

// Issue #3407: the key history of a grant or token, as its rows say it, and the query of its filters.
describe('the key history model', () => {
  const base = { id: 'e1', at: '2026-12-14T10:00:00.000Z', userId: 'u1', credential: { tokenId: '0123456789abcdef' }, outcome: 'allowed' as const };
  it('says what an entry did, and what came of it', () => {
    expect(keyUseWhat({ ...base, kind: 'request', method: 'POST', path: '/ui/api/jobs/j1', action: 'approve' })).toBe('POST /ui/api/jobs/j1 (approve)');
    expect(keyUseWhat({ ...base, kind: 'lifecycle', action: 'api_grant.refreshed' })).toBe('refreshed: a new API token');
    expect(keyUseWhat({ ...base, kind: 'lifecycle', action: 'something.new' })).toBe('something.new');
    expect(keyUseResult({ ...base, kind: 'request', status: 403, outcome: 'refused', reason: 'no box token' })).toBe('403 refused · no box token');
    expect(keyUseResult({ ...base, kind: 'request', status: 200 })).toBe('200 allowed');
    expect(keyUseResult({ ...base, kind: 'lifecycle', action: 'api_token.ended', reason: 'expired-idle' })).toBe('expired-idle');
    expect(keyUseResult({ ...base, kind: 'lifecycle', outcome: 'refused', reason: 'a spent refresh token was sent again' })).toBe('refused · a spent refresh token was sent again');
  });
  it('an exchanged token\'s line says where it was last used from', () => {
    const t = { id: '0123456789abcdef', label: 'Bot', role: 'viewer' as const, box: false, startedAt: '2026-10-10T10:00:00Z', expiresAt: '2026-10-10T10:15:00Z', lastUsedAt: '2026-10-10T10:05:00Z', lastUsedFrom: '10.0.0.2' };
    expect(apiTokenLine(t)).toMatch(/ · last used .+ from 10\.0\.0\.2$/);
  });
  it('the query names each filter given, its times as ISO, and the cursor', () => {
    expect(keyHistoryQuery(NO_KEY_HISTORY_FILTERS)).toBe('');
    expect(keyHistoryQuery({ ...NO_KEY_HISTORY_FILTERS, result: 'refused', route: ' /api/jobs ' }, 'c|1')).toBe('?route=%2Fapi%2Fjobs&result=refused&cursor=c%7C1');
    expect(keyHistoryQuery({ ...NO_KEY_HISTORY_FILTERS, since: '2026-12-14T10:00:00.000Z' })).toBe('?since=2026-12-14T10%3A00%3A00.000Z');
  });

  it('names the other keys (issue #3407 part 2): their ids, their line, and the steps of their life', () => {
    for (const id of ['0123456789abcdef', 'mt-0123456789abcdef', 'lpk-0123456789abcdef', 'sw-alerts', 'mk-0123456789abcdef', 'jp-4f1c2b7e-9d3a-4e8b-a1f2-0c9d8e7f6a5b']) expect(isKeyId(id), id).toBe(true);
    for (const id of ['', 'mt-xyz', `mt-${'a'.repeat(64)}`, 'sw-', 'mk-xyz', 'jp-', 'nope']) expect(isKeyId(id), id).toBe(false);
    const line = otherKeyLine({ id: 'mt-0123456789abcdef', kind: 'metrics-token', userId: 'u', live: true, createdAt: '2026-12-14T10:00:00.000Z', madeBy: 'Admin', lastUsedAt: '2026-12-14T11:00:00.000Z', lastUsedFrom: 'loopback' });
    expect(line).toMatch(/^metrics token · made .+ by Admin · last used .+ from loopback$/);
    expect(otherKeyLine({ id: 'sw-alerts', kind: 'signal-webhook', userId: 'u', live: true })).toBe('signed webhook · not used yet');
    expect(keyUseWhat({ id: 'e', at: '2026-12-14T10:00:00.000Z', userId: 'u', credential: {}, kind: 'lifecycle', outcome: 'allowed', action: 'lane_pool_key.revoked' })).toBe('lane pool key revoked');
  });
});
