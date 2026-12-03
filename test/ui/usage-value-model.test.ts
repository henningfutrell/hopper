// Issue #3021 part 4: the value metrics' words on Usage — each cell, and one line per billing mode. A subscription's figure
// is a list-price equivalent and its seat fee; no cell or line calls an equivalent figure billed. Pure.
import { describe, expect, it } from 'vitest';
import type { AccountMonthValue, ModeMonthValue } from '../../src/domain/usage-value.ts';
import { modeValueLine, valueCells } from '../../ui/src/model/usage-value.ts';

const spend = { costKnown: true, unpricedTokens: 0, tokens: 1_000_000, jobs: 1 };
const max: AccountMonthValue = { account: 'max@example.com', month: '2026-11', mode: 'subscription', equivalentUsd: 8, billedUsd: 0, ...spend, seatFeeUsd: 200, seatValue: 0.04, mergedPullRequests: 2, perMergedPullRequest: { equivalentUsd: 4, billedUsd: 0 } };
const ent: AccountMonthValue = { account: 'ent@example.com', month: '2026-11', mode: 'usage-based', equivalentUsd: 4, billedUsd: 4, ...spend, mergedPullRequests: 0 };

describe('the value metrics on Usage (issue #3021 part 4)', () => {
  it('gives a subscription its equivalent and seat fee, and a usage-based account its billed cost', () => {
    expect(valueCells(max)).toEqual({ equivalent: '$8.00', billed: 'seat $200.00', seatValue: '0.04×', perMerged: '$4.00 equivalent · 2 merged' });
    expect(valueCells(ent)).toEqual({ equivalent: '$4.00', billed: '$4.00', seatValue: '—', perMerged: 'none merged' });
    expect(valueCells({ ...max, seatFeeUsd: undefined, seatValue: undefined }).billed).toBe('no seat fee set');
    expect(valueCells({ ...ent, costKnown: false, unpricedTokens: 500 }).equivalent).toBe('~$4.00');
  });

  it('says each mode in one line, never calling an equivalent billed', () => {
    const sub: ModeMonthValue = { mode: 'subscription', month: '2026-11', equivalentUsd: 12, billedUsd: 0, ...spend, seats: 2, perSeatUsd: 4, seatFeesUsd: 200, seatValue: 0.02, mergedPullRequests: 1, perMergedPullRequest: { equivalentUsd: 12, billedUsd: 0 } };
    expect(modeValueLine(sub)).toBe('Subscription: $12.00 list-price equivalent, not billed per token · 2 seats, $4.00 equivalent per seat · seat value 0.02× of $200.00 in seat fees · $12.00 equivalent per merged pull request (1).');
    const based: ModeMonthValue = { mode: 'usage-based', month: '2026-11', equivalentUsd: 4, billedUsd: 4, ...spend, unpricedTokens: 1_500_000, costKnown: false, seats: 1, perSeatUsd: 4, mergedPullRequests: 0 };
    expect(modeValueLine(based)).toBe('Usage-based: $4.00 billed · 1 seat, $4.00 per seat · no pull request merged · 1.5M unpriced tokens not counted.');
  });
});
