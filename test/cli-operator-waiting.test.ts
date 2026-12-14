// Issue #3374 part 2: `hopper waiting snapshot` and `hopper waiting history` read the room's ordering snapshots.
import { describe, expect, it } from 'vitest';
import { waitingCall } from '../src/cli-operator-waiting.ts';

describe('hopper waiting snapshot and history (issue #3374 part 2)', () => {
  it('reads the newest snapshot, one by its version, the history, and one job\'s places', () => {
    const latest = waitingCall(['snapshot']), one = waitingCall(['snapshot', '7']);
    expect([latest.role, latest.path, one.path]).toEqual(['viewer', '/api/waiting-room/order-snapshots/latest', '/api/waiting-room/order-snapshots/7']);
    expect(latest.pick!({ snapshot: { version: 3 } })).toEqual({ version: 3 });
    const all = waitingCall(['history']), job = waitingCall(['history', 'job-1']);
    expect([all.path, job.path]).toEqual(['/api/waiting-room/order-snapshots', '/api/waiting-room/order-snapshots?jobId=job-1']);
    expect(all.pick!({ snapshots: [1] })).toEqual([1]);
    expect(job.pick!({ snapshots: [1], places: [2] })).toEqual([2]);
    expect(() => waitingCall(['snapshot', '1', '2'])).toThrow();
  });
});
