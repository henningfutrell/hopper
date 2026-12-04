// Issue #3176 part 18: the A2A provenance gateway's rule. A peer job's act on another job (a session message, a park, a
// pick-up) carries its provenance tag, and is refused when the peer's trust level is below the target's, or either level
// is not known. A job that got a peer's message learns into shared memory only for a person to promote.
import { describe, expect, it } from 'vitest';
import { a2aRefusal, peerInput, provenanceOf, provenanceText } from '../../src/domain/a2a-gateway.ts';

describe('the A2A gateway (issue #3176 part 18)', () => {
  it('lets a peer reach a job of its own trust level or a lower one', () => {
    expect(a2aRefusal('trusted', 'trusted')).toBeUndefined();
    expect(a2aRefusal('owner', 'approved')).toBeUndefined();
    expect(a2aRefusal('approved', 'screened')).toBeUndefined();
  });

  it('refuses a peer below the target, a quarantined peer, and a level it cannot verify', () => {
    expect(a2aRefusal('screened', 'approved')).toMatch(/screened.*below.*approved/);
    expect(a2aRefusal('approved', 'owner')).toMatch(/below/);
    expect(a2aRefusal('quarantined', 'quarantined')).toMatch(/quarantined/);
    expect(a2aRefusal(undefined, 'approved')).toMatch(/sending job's trust stamp/);
    expect(a2aRefusal('trusted', undefined)).toMatch(/target job's trust stamp/);
  });

  it('tags a message with the sender, its level and its repository, and says so to the target', () => {
    const tag = provenanceOf({ id: 'job-3', source: { repo: 'Octo/Tools' } }, 'trusted');
    expect(tag).toEqual({ fromJob: 'job-3', level: 'trusted', repo: 'octo/tools' });
    expect(provenanceOf({ id: 'job-4' }, undefined)).toEqual({ fromJob: 'job-4', level: 'none' });
    expect(provenanceText(tag)).toBe('provenance: job job-3, trust level trusted, repository octo/tools');
  });

  it('a job had peer input when it got a session message from another job', () => {
    expect(peerInput({})).toBe(false);
    expect(peerInput({ notes: [{ state: 'delivered' }] })).toBe(false);
    expect(peerInput({ notes: [{ state: 'queued', fromJob: 'job-2' }] })).toBe(false);
    expect(peerInput({ notes: [{ state: 'delivered', fromJob: 'job-2' }] })).toBe(true);
  });
});
