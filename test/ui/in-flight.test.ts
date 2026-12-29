// In flight's words (issues #1113, #1164): the whole parts for the header's badge and the card's hover, and one short line
// for the dashboard's card (issue #3503) that names only the parts that are not 0.
import { describe, expect, it } from 'vitest';
import { inFlightParts, inFlightShort } from '../../ui/src/model/in-flight.ts';
import type { InFlight } from '../../ui/src/model/wire.ts';

const f = (running: number, ownCommand: number, pullRequests: number): InFlight => ({ total: running + ownCommand + pullRequests, running, ownCommand, pullRequests });

describe('In flight in words', () => {
  it('the whole parts, every one named', () => {
    expect(inFlightParts(f(2, 0, 1))).toBe('2 running · 0 on its own command · 1 pull request in checks or the merge');
  });

  it('the short line names only the parts that are not 0', () => {
    expect(inFlightShort(f(2, 0, 0))).toBe('2 running');
    expect(inFlightShort(f(0, 1, 3))).toBe('1 own command · 3 PRs landing');
    expect(inFlightShort(f(1, 0, 1))).toBe('1 running · 1 PR landing');
    expect(inFlightShort(f(0, 0, 0))).toBe('none');
  });
});
