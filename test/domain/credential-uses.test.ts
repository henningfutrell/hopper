// The key history (issue #3407), pure: what an entry keeps of a request — its target and its texts, each masked so no token,
// full hash or Authorization value is kept —, the cursor of a page, and the filters a query may name.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  credentialUseCursor, credentialUseCursorOf, credentialUseFilterProblem, credentialUseRetentionCut, jobProxyKeyId, keyHashPart, machineKeyId, maskSecrets, otherKeyId, otherKeyKindOf, outcomeOf, targetOf,
} from '../../src/domain/credential-uses.ts';

const TOKEN = `hopper_at_${'ab12'.repeat(16)}`;

describe('the key history, pure', () => {
  it('masks a token, a full hash and an Authorization value; an id as listed stays', () => {
    expect(maskSecrets(`refused ${TOKEN} here`)).toBe('refused hopper_… here');
    expect(maskSecrets(`hopper_rt_${'f'.repeat(64)}`)).toBe('hopper_…');
    expect(maskSecrets(`hash ${'0a'.repeat(32)} end`)).toBe('hash … end');
    expect(maskSecrets('Bearer abc.def.ghi')).toBe('Bearer …');
    expect(maskSecrets(`a ${'x'.repeat(60)} b`)).toBe('a … b');
    expect(maskSecrets('token 0123456789abcdef revoked')).toBe('token 0123456789abcdef revoked');
    expect(maskSecrets('y'.repeat(40), 10)).toBe(`${'y'.repeat(9)}…`);
  });

  it('a target is the route parameters, then the body\'s ids, masked; none when there are none', () => {
    expect(targetOf({ id: 'job-7' }, { action: 'approve', jobId: 'job-7', repo: 'acme/app', note: 'free text' })).toBe('id=job-7 jobId=job-7 repo=acme/app');
    expect(targetOf({}, { number: 42 })).toBe('number=42');
    expect(targetOf({ code: TOKEN }, undefined)).toBe('code=hopper_…');
    expect(targetOf(undefined, undefined)).toBeUndefined();
    expect(targetOf({}, ['id'])).toBeUndefined();
  });

  it('an answer of 400 or above is refused', () => {
    expect(outcomeOf(200)).toBe('allowed');
    expect(outcomeOf(302)).toBe('allowed');
    expect(outcomeOf(401)).toBe('refused');
    expect(outcomeOf(403)).toBe('refused');
  });

  it('a cursor is a time and an id; a bad cursor or time is said so', () => {
    const c = credentialUseCursorOf({ at: '2026-12-14T10:00:00.000Z', id: 'e1' });
    expect(credentialUseCursor(c)).toEqual({ at: '2026-12-14T10:00:00.000Z', id: 'e1' });
    expect(credentialUseCursor('nope')).toBeUndefined();
    expect(credentialUseFilterProblem({ since: 'yesterday' })).toBe('since is an ISO time');
    expect(credentialUseFilterProblem({ cursor: 'x|' })).toBe('cursor is the next of a page');
    expect(credentialUseFilterProblem({ since: '2026-12-14T10:00:00Z', cursor: c })).toBeUndefined();
  });

  it('the retention cut is the given days before now', () => {
    expect(credentialUseRetentionCut(2, new Date('2026-12-14T10:00:00.000Z'))).toBe('2026-12-12T10:00:00.000Z');
  });

  it('names another key by its kind\'s prefix and a part of its own, never a whole hash (part 2)', () => {
    const hash = 'ab'.repeat(32);
    expect(keyHashPart(hash)).toBe('ab'.repeat(8));
    expect(otherKeyId('metrics-token', keyHashPart(hash))).toBe(`mt-${'ab'.repeat(8)}`);
    expect(otherKeyId('lane-pool-key', keyHashPart(hash))).toBe(`lpk-${'ab'.repeat(8)}`);
    expect(otherKeyId('signal-webhook', 'alerts')).toBe('sw-alerts');
    expect(otherKeyKindOf(`mt-${'ab'.repeat(8)}`)).toBe('metrics-token');
    expect(otherKeyKindOf(`lpk-${'ab'.repeat(8)}`)).toBe('lane-pool-key');
    expect(otherKeyKindOf('sw-alerts')).toBe('signal-webhook');
    expect(otherKeyKindOf('0123456789abcdef')).toBeUndefined();
    // Its id passes the mask as it is: the history names it.
    expect(maskSecrets(`mt-${'ab'.repeat(8)}`)).toBe(`mt-${'ab'.repeat(8)}`);
  });

  it('names a machine key by the start of its SHA-256, and a job\'s proxy token by its job (part 3)', () => {
    const key = 'K'.repeat(43);
    expect(machineKeyId(key)).toBe(`mk-${createHash('sha256').update(key).digest('hex').slice(0, 16)}`);
    expect(otherKeyKindOf(machineKeyId(key))).toBe('machine-key');
    expect(jobProxyKeyId('job-1')).toBe('jp-job-1');
    expect(otherKeyKindOf('jp-job-1')).toBe('job-proxy-token');
  });
});
