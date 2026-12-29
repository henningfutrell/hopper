// Issue #3403: each hold a job can have names the next action — the exact command that clears it, its route, and who
// may run it —, so a person or an agent with no prior context knows what to do.
import { describe, expect, it } from 'vitest';
import { ADMIN_WHO, OPERATOR_BOX_WHO, OPERATOR_WHO, holdActions, isStampHold } from '../../src/domain/hold-actions.ts';
import { QUARANTINED_HOLD, STAMP_MISMATCH, STAMP_MISSING } from '../../src/domain/trust-stamp.ts';
import { AWAITING_ACCEPTANCE, ORIGIN_PENDING, TEXT_CHANGED } from '../../src/decider/index.ts';
import { GATE_HOLD } from '../../src/domain/blast-radius.ts';
import { isBoxAction } from '../../src/http/ui/box-actions.ts';

const ID = '3aa9f9d2-1111-4000-8000-000000000000';
const commands = (reason: string) => holdActions(ID, reason).map((a) => a.command);

describe('the next actions of a held job (issue #3403)', () => {
  it('a quarantine is lifted by unquarantine; a lowered trust by approve-trust: two holds, two commands', () => {
    expect(commands(QUARANTINED_HOLD)).toEqual([`hopper job unquarantine ${ID}`, `hopper job cancel ${ID}`]);
    expect(commands('trust stamp untrusted is below approved (edit:text): held; a person approves its trust on the job, or cancels it'))
      .toEqual([`hopper job approve-trust ${ID}`, `hopper job cancel ${ID}`]);
  });

  it('names the command of every other hold, and a hold that ends by itself says so', () => {
    expect(commands('trust stamp untrusted is below approved: held; a person approves its item in Intake, or cancels it')[0]).toBe('hopper intake list, then hopper intake approve <key>');
    expect(commands(ORIGIN_PENDING)[0]).toBe('hopper intake list, then hopper intake approve <key>');
    expect(holdActions(ID, 'trust stamp approved is below trusted (intake strictness strict at the repository): held; an admin changes the intake strictness in Settings → Intake, or a person cancels it')[0]!.who).toBe(ADMIN_WHO);
    expect(commands(STAMP_MISSING)).toEqual([`hopper job cancel ${ID}`, `hopper job rerun ${ID}`]);
    expect(commands(STAMP_MISMATCH)).toEqual([`hopper job cancel ${ID}`, `hopper job rerun ${ID}`]);
    expect(commands(TEXT_CHANGED)).toEqual([`hopper job keep-original ${ID}`, `hopper job accept-new-text ${ID}`, `hopper job cancel ${ID}`]);
    expect(commands(AWAITING_ACCEPTANCE)[0]).toBe(`hopper job accept ${ID}`);
    expect(commands(`${AWAITING_ACCEPTANCE}: waiting room: held by a person`)[0]).toBe(`hopper job accept ${ID}`);
    expect(commands('held by problem: GitHub is down')[0]).toContain('hopper problem release <problem id>');
    expect(commands(`${GATE_HOLD}: prod`)[0]).toBe(`hopper job gate-pass ${ID}`);
    const other = holdActions(ID, 'no free lane');
    expect(other[0]!.does).toContain('ends by itself');
    expect(other.at(-1)!.command).toBe(`hopper job cancel ${ID}`);
    expect(holdActions(ID, undefined)).toEqual([]);
  });

  it('says a box action needs a grant with --box exactly when its route is a box action', () => {
    const reasons = [QUARANTINED_HOLD, 'trust stamp untrusted is below approved (edit:text): held; a person approves its trust on the job', TEXT_CHANGED, STAMP_MISSING, 'no free lane'];
    for (const a of reasons.flatMap((r) => holdActions(ID, r)).filter((x) => x.route.startsWith(`POST /ui/api/jobs/${ID}/`))) {
      const route = a.route.replace('POST ', '').replace(ID, ':id');
      expect(a.who, route).toBe(isBoxAction(route) ? OPERATOR_BOX_WHO : OPERATOR_WHO);
    }
  });

  it('reads a hold kept with an em-dash before the copy changed (issue #3502)', () => {
    const old = ['quarantined by a person: held — a person lifts the quarantine, or cancels it',
      'no trust stamp: held — the hopper did not make this job, or made it before stamps; cancel it, or run its item again',
      'its trust stamp does not match the job: held — the job changed outside the hopper; cancel it, or run its item again'];
    expect(old.map(commands)).toEqual([QUARANTINED_HOLD, STAMP_MISSING, STAMP_MISMATCH].map(commands));
    expect(old.every(isStampHold)).toBe(true);
  });

  it('knows the holds a trust stamp gives', () => {
    expect([QUARANTINED_HOLD, STAMP_MISSING, STAMP_MISMATCH, 'trust stamp untrusted is below approved'].every(isStampHold)).toBe(true);
    expect([AWAITING_ACCEPTANCE, TEXT_CHANGED, undefined].some(isStampHold)).toBe(false);
  });
});
