// Issue #3477: every failure has a failure code: its known cause's id, and a 4xx status (a precondition, the
// configuration or the job's own work) or a 5xx one (the hopper, the machine or the run), so a bot can tell them apart.
import { describe, expect, it } from 'vitest';
import { BUILTIN_CAUSES, failedWith, failureCodeOf } from '../../src/failures/causes.ts';

describe('failure codes', () => {
  it('omp with no herdr on the machine is a failed precondition', () => {
    expect(failureCodeOf('herdr is required: omp does not run on studio, because herdr is not installed there.')).toEqual({ status: 412, code: 'herdr-required' });
  });

  it('a failure of the job\'s set-up is 4xx, one of the hopper or the machine 5xx', () => {
    expect(failureCodeOf('unknown executor: nope')).toEqual({ status: 422, code: 'invalid-spec' });
    expect(failureCodeOf('claude: not logged in')).toEqual({ status: 401, code: 'login-expired' });
    expect(failureCodeOf('interrupted by daemon restart')).toEqual({ status: 503, code: 'daemon-restart' });
    expect(failureCodeOf('timed out')).toEqual({ status: 504, code: 'timed-out' });
  });

  it('a failure with no known cause is 500, unknown', () => {
    expect(failureCodeOf('omp on studio printed no session: {"type":"x"}')).toEqual({ status: 500, code: 'unknown' });
  });

  it('every built-in cause has a 4xx or 5xx status', () => {
    for (const c of BUILTIN_CAUSES) expect(c.status >= 400 && c.status < 600, c.id).toBe(true);
  });

  it('goes with the error, on the job and its event', () => {
    expect(failedWith('timed out')).toEqual({ error: 'timed out', failureCode: { status: 504, code: 'timed-out' } });
  });
});
