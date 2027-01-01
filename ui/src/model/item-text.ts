// What the job view says of a job's item text (issue #3585): when its snapshot was recorded and why, and whether the issue
// changed since. Pure words; the view reads `GET /api/jobs/:id/item-text`.
import type { ItemTextView } from '../../../src/domain/item-updates.ts';

const REASONS: Record<string, string> = {
  intake: 'when its first job was made',
  backfill: 'from its first job, by the backfill',
  accepted: 'when a person accepted its new text',
  approved: 'when a person approved its request card',
};

/** Why the snapshot was recorded, in plain words. */
export const snapshotReasonText = (reason: string): string => REASONS[reason] ?? reason;

/** What changed since the snapshot, in plain words; undefined: nothing a person has to decide. */
export function changedText(v: ItemTextView): string | undefined {
  const c = v.changed;
  if (!c) return undefined;
  const parts = [c.title ? 'its title' : undefined, c.body ? 'its body' : undefined, c.newComments ? `${c.newComments} new ${c.newComments === 1 ? 'comment' : 'comments'}` : undefined].filter(Boolean);
  const what = parts.length ? parts.join(', ') : 'its text';
  return c.started ? `The issue changed after the job started (${what}): the job was told, and goes on.` : `The issue changed since the snapshot (${what}): it holds the job until a person decides.`;
}
