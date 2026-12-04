// The deploy fingerprint of a UI audit target (issue #3232 part 5, design.md "UI audit loop"): what a monitor plugin reads of
// the target's deploy, made into a fingerprint by the hopper. The first read only takes the mark; another fingerprint is a
// deploy, which marks every UI state changed; a read that fails changes nothing.
import { describe, expect, it } from 'vitest';
import { deployReadOf, deployVerdict } from '../../src/domain/ui-audit-deploy.ts';

describe('the deploy fingerprint of a UI audit target', () => {
  it('is the hash of the fields the monitor answered, in any order', () => {
    const a = deployReadOf('deploys', { fields: { status: 200, body: 'ab12' } });
    const b = deployReadOf('deploys', { fields: { body: 'ab12', status: 200 } });
    expect(a).toEqual(b);
    expect(a).toEqual({ fingerprint: expect.stringMatching(/^[0-9a-f]+$/) });
    expect(deployReadOf('deploys', { fields: { status: 200, body: 'cd34' } })).not.toEqual(a);
  });

  it('is no fingerprint when no monitor of that name is set, or it answers no observation', () => {
    expect(deployReadOf('deploys', undefined)).toEqual({ problem: 'no monitor plugin instance is named deploys' });
    expect(deployReadOf('deploys', { nope: 1 })).toEqual({ problem: 'monitor deploys: the observation has no fields' });
  });

  it('takes the first mark, then tells the same from a deploy', () => {
    const read = deployReadOf('deploys', { fields: { v: '1.2.3' } });
    if (!('fingerprint' in read)) throw new Error('no fingerprint');
    expect(deployVerdict(undefined, read)).toBe('first');
    expect(deployVerdict(read.fingerprint, read)).toBe('same');
    expect(deployVerdict('0000', read)).toBe('changed');
    expect(deployVerdict('0000', { problem: 'down' })).toBe('unread');
  });
});
