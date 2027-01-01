// The job view's Issue text panel words (issue #3585): why the snapshot was recorded, and whether the issue changed since —
// a change seen after the start holds nothing, one seen before holds the job.
import { describe, expect, it } from 'vitest';
import { changedText, snapshotReasonText } from '../../ui/src/model/item-text.ts';
import type { ItemTextView } from '../../src/domain/item-updates.ts';

const base: ItemTextView = { snapshot: { recordedAt: '2027-01-01T10:00:00.000Z', reason: 'intake', hash: 'a'.repeat(64) }, changed: null, toldAt: null };

describe('the Issue text panel words (issue #3585)', () => {
  it('says why the snapshot was recorded', () => {
    expect(snapshotReasonText('intake')).toBe('when its first job was made');
    expect(snapshotReasonText('accepted')).toBe('when a person accepted its new text');
  });

  it('no change: nothing to say', () => {
    expect(changedText(base)).toBeUndefined();
  });

  it('a change after the start: the job was told, and goes on', () => {
    expect(changedText({ ...base, changed: { detectedAt: '2027-01-01T11:00:00.000Z', title: false, body: true, newComments: 2, started: true } }))
      .toBe('The issue changed after the job started (its body, 2 new comments): the job was told, and goes on.');
  });

  it('a change before the start: it holds the job', () => {
    expect(changedText({ ...base, changed: { detectedAt: '2027-01-01T11:00:00.000Z', title: true, body: false, newComments: 0, started: false } }))
      .toBe('The issue changed since the snapshot (its title): it holds the job until a person decides.');
  });
});
