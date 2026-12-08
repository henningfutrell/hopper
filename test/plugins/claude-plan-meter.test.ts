// Issue #3311: an Enterprise seat read as `live` when the plan string `claude auth status` gives was anything but one that
// holds "enterprise", so Usage showed nothing. `auto` now resolves a plan it does not know (or none) by the read: `/usage`
// printed no usage limits is analytics, windows live, a failed read unresolved. A plan it knows keeps its meter, so a Max
// account whose read printed none is still usage unknown (issue #2919). The account's detail says which meter and why.
// Unit test of the pure `resolveMeter`.
//
// Feature: the meter of an account whose plan is not known
//   Scenario: set, it is as set
//   Scenario: an Enterprise plan is analytics; a Max, Pro, Team or Free plan is live, whatever the read
//   Scenario: another plan, or none, resolves by the read
//   Scenario: an account signed out, or not read, resolves nothing
import { describe, expect, it } from 'vitest';
import type { Account } from '../../src/domain/types.ts';
import { resolveMeter } from '../../src/plugins/usage-source/claude-plan/index.ts';

const account = (plan?: string, over: Partial<Account> = {}): Account => ({ service: 'claude', identity: 'seat@example.com', detail: plan ? { plan } : {}, ...over });
const NONE = { problem: 'usage unavailable: claude printed no usage limits', printedNone: true as const };
const WINDOWS = { windows: [{ window: 'session', used: 1 }] };
const FAILED = { problem: 'usage unavailable: Usage is not available right now' };

describe('the meter of an account (issue #3311)', () => {
  it('set: as set', () => {
    expect(resolveMeter('live', account('enterprise'), NONE)).toEqual({ meter: 'live', why: 'live (set)' });
    expect(resolveMeter('analytics', account('max'), FAILED)).toEqual({ meter: 'analytics', why: 'analytics (set)' });
  });

  it('an Enterprise plan is analytics; a Max, Pro, Team or Free plan is live, whatever the read', () => {
    expect(resolveMeter('auto', account('Enterprise'), FAILED)).toEqual({ meter: 'analytics', why: 'analytics (auto: an Enterprise plan)' });
    for (const plan of ['max', 'pro', 'team', 'free']) expect(resolveMeter('auto', account(plan), NONE)).toEqual({ meter: 'live', why: `live (auto: plan ${plan})` });
  });

  it('another plan, or none, resolves by the read', () => {
    expect(resolveMeter('auto', account('seat_tier_x'), NONE))
      .toEqual({ meter: 'analytics', why: 'analytics (auto: plan "seat_tier_x" not recognized, and /usage printed no usage limits)' });
    expect(resolveMeter('auto', account(), NONE)).toEqual({ meter: 'analytics', why: 'analytics (auto: no plan named, and /usage printed no usage limits)' });
    expect(resolveMeter('auto', account('seat_tier_x'), WINDOWS))
      .toEqual({ meter: 'live', why: 'live (auto: plan "seat_tier_x" not recognized, and /usage printed usage windows)' });
    expect(resolveMeter('auto', account('seat_tier_x'), FAILED)).toEqual({});
  });

  it('an account signed out, or not read, resolves nothing', () => {
    expect(resolveMeter('auto', account(undefined, { signedOut: true, problem: 'not logged in' }), NONE)).toEqual({});
    expect(resolveMeter('auto', account(undefined, { problem: 'claude auth status failed' }), NONE)).toEqual({});
  });
});
