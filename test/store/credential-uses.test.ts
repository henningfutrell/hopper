// The key history's store (issue #3407, instance migration 53): one row per request made with an API token and per step of a
// token's or a grant's life, and one row per credential with its last use. A list is one user's entries of one credential, by
// its token id or its grant id, newest first, with filters by route, result and time and a cursor; the prune removes only
// what is past the cut. The real database.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CredentialUse } from '../../src/domain/credential-uses.ts';
import type { InstanceStore } from '../../src/domain/ports.ts';
import { openInstanceStore } from '../../src/store/index.ts';
import { fixedClock, useTempStore } from './helpers.ts';

const t = useTempStore();
let instance: InstanceStore;
beforeEach(() => { instance = openInstanceStore({ url: t.url(), clock: fixedClock() }); });
afterEach(() => instance.close());

let n = 0;
const use = (o: Partial<CredentialUse> & { at: string }): CredentialUse => ({
  id: `e${++n}`, userId: 'u1', credential: { tokenId: 'aaaaaaaaaaaaaaaa', grantId: 'gggggggggggggggg', label: 'Bot' }, kind: 'request',
  method: 'GET', route: '/api/jobs', path: '/api/jobs', status: 200, outcome: 'allowed', from: '10.0.0.2', ...o,
});

describe('the key history store', () => {
  it('lists one credential\'s entries by token id or grant id, newest first, only the user\'s', () => {
    const uses = instance.credentialUses;
    uses.add(use({ at: '2026-12-14T10:00:00.000Z' }));
    uses.add(use({ at: '2026-12-14T10:01:00.000Z', credential: { tokenId: 'bbbbbbbbbbbbbbbb', grantId: 'gggggggggggggggg' }, method: 'POST', route: '/ui/api/jobs', path: '/ui/api/jobs', action: 'approve', target: 'id=j1', status: 403, outcome: 'refused', reason: 'no box token' }));
    uses.add(use({ at: '2026-12-14T10:02:00.000Z', kind: 'lifecycle', credential: { grantId: 'gggggggggggggggg' }, action: 'api_grant.refreshed', method: undefined, route: undefined, path: undefined, status: undefined }));
    uses.add(use({ at: '2026-12-14T10:03:00.000Z', userId: 'u2' }));
    const byGrant = uses.list({ userId: 'u1', id: 'gggggggggggggggg', limit: 10 });
    expect(byGrant.map((u) => u.at)).toEqual(['2026-12-14T10:02:00.000Z', '2026-12-14T10:01:00.000Z', '2026-12-14T10:00:00.000Z']);
    expect(byGrant[1]).toEqual({
      id: byGrant[1]!.id, at: '2026-12-14T10:01:00.000Z', userId: 'u1', credential: { tokenId: 'bbbbbbbbbbbbbbbb', grantId: 'gggggggggggggggg' }, kind: 'request',
      method: 'POST', route: '/ui/api/jobs', path: '/ui/api/jobs', action: 'approve', target: 'id=j1', status: 403, outcome: 'refused', reason: 'no box token', from: '10.0.0.2',
    });
    expect(uses.list({ userId: 'u1', id: 'aaaaaaaaaaaaaaaa', limit: 10 })).toHaveLength(1);
    expect(uses.list({ userId: 'u2', id: 'gggggggggggggggg', limit: 10 })).toHaveLength(1);
    expect(uses.ownerOf('aaaaaaaaaaaaaaaa')).toBe('u2');
    expect(uses.ownerOf('ffffffffffffffff')).toBeUndefined();
  });

  it('filters by route, path, action, result and time; a cursor pages', () => {
    const uses = instance.credentialUses;
    for (let i = 0; i < 5; i++) uses.add(use({ at: `2026-12-14T10:0${i}:00.000Z`, ...(i % 2 ? { status: 403, outcome: 'refused' as const } : {}) }));
    uses.add(use({ at: '2026-12-14T10:06:00.000Z', route: '/api/jobs/:id', path: '/api/jobs/j_1' }));
    uses.add(use({ at: '2026-12-14T10:07:00.000Z', kind: 'lifecycle', action: 'api_grant.minted' }));
    const q = { userId: 'u1', id: 'gggggggggggggggg', limit: 50 };
    expect(uses.list({ ...q, result: 'refused' })).toHaveLength(2);
    expect(uses.list({ ...q, result: 'allowed' })).toHaveLength(4);
    expect(uses.list({ ...q, result: 'lifecycle' })).toHaveLength(1);
    expect(uses.list({ ...q, route: '/api/jobs/:id' })).toHaveLength(1);
    expect(uses.list({ ...q, route: '/api/jobs/j_' })).toHaveLength(1); // a path's start; `_` is no wildcard
    expect(uses.list({ ...q, route: '/api/jobs' })).toHaveLength(7);
    expect(uses.list({ ...q, route: 'api_grant.minted' })).toHaveLength(1);
    expect(uses.list({ ...q, since: '2026-12-14T10:03:00.000Z', before: '2026-12-14T10:05:00.000Z' }).map((u) => u.at)).toEqual(['2026-12-14T10:04:00.000Z', '2026-12-14T10:03:00.000Z']);
    const first = uses.list({ ...q, limit: 3 });
    const last = first[first.length - 1]!;
    expect(uses.list({ ...q, olderThan: { at: last.at, id: last.id } }).map((u) => u.at)).toEqual(['2026-12-14T10:03:00.000Z', '2026-12-14T10:02:00.000Z', '2026-12-14T10:01:00.000Z', '2026-12-14T10:00:00.000Z']);
  });

  it('a request is the last use of its token and its grant; a step of its life is not', () => {
    const uses = instance.credentialUses;
    uses.add(use({ at: '2026-12-14T10:00:00.000Z', from: '10.0.0.2' }));
    uses.add(use({ at: '2026-12-14T10:05:00.000Z', from: '10.0.0.3', credential: { tokenId: 'bbbbbbbbbbbbbbbb', grantId: 'gggggggggggggggg' } }));
    uses.add(use({ at: '2026-12-14T10:09:00.000Z', kind: 'lifecycle', action: 'api_grant.revoked', from: '10.0.0.9' }));
    const last = uses.lastUses('u1');
    expect(last.get('aaaaaaaaaaaaaaaa')).toEqual({ at: '2026-12-14T10:00:00.000Z', from: '10.0.0.2' });
    expect(last.get('bbbbbbbbbbbbbbbb')).toEqual({ at: '2026-12-14T10:05:00.000Z', from: '10.0.0.3' });
    expect(last.get('gggggggggggggggg')).toEqual({ at: '2026-12-14T10:05:00.000Z', from: '10.0.0.3' });
    expect(uses.lastUses('u2').size).toBe(0);
  });

  it('the prune removes only the entries and last uses past the cut; the retention is an instance setting', () => {
    const uses = instance.credentialUses;
    uses.add(use({ at: '2026-01-01T00:00:00.000Z', credential: { tokenId: 'cccccccccccccccc' } }));
    uses.add(use({ at: '2026-12-14T10:00:00.000Z' }));
    expect(uses.prune('2026-06-01T00:00:00.000Z')).toBe(1);
    expect(uses.list({ userId: 'u1', id: 'cccccccccccccccc', limit: 10 })).toEqual([]);
    expect(uses.lastUses('u1').has('cccccccccccccccc')).toBe(false);
    expect(uses.list({ userId: 'u1', id: 'aaaaaaaaaaaaaaaa', limit: 10 })).toHaveLength(1);
    expect(uses.retentionDays()).toBeUndefined();
    uses.setRetentionDays(30);
    expect(uses.retentionDays()).toBe(30);
  });
});
