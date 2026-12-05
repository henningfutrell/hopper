// Issue #3294 part 2: a router advice action the behavior taxonomy leaves out is off. The live router reads advice of an
// off action as `proceed_full`, the advice of no router, and says why in its reason.
import { describe, expect, it } from 'vitest';
import { createLiveRouter } from '../../src/plugins/router-slot.ts';
import type { Advice } from '../../src/domain/types.ts';

const AT = '2026-12-05T10:00:00.000Z';
const advice: Advice = { action: 'stop_retry', reason: 'it failed three times', details: { tries: 3 }, source: 'gate-router', at: AT };

function live(on: readonly string[]) {
  return createLiveRouter({ spec: { name: 'gates', plugin: 'gate-router' }, plugin: 'gate-router', detection: { status: 'available' }, router: { name: 'gates', advise: async () => advice } },
    { now: () => new Date(AT) }, () => on);
}

describe('router advice through the behavior taxonomy', () => {
  it('keeps advice of an action the taxonomy names', async () => {
    expect(await live(['proceed_full', 'stop_retry']).router.advise({ id: 'j1' } as never)).toEqual(advice);
  });

  it('reads advice of an action the taxonomy leaves out as proceed_full', async () => {
    expect(await live(['proceed_full']).router.advise({ id: 'j1' } as never)).toEqual({
      ...advice, action: 'proceed_full', reason: 'router gates advised stop_retry, which is off in the behavior taxonomy: it proceeds (it failed three times)',
    });
  });
});
