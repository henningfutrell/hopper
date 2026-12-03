// The routing savings (issue #3020 part 7): each routed job's actual cost next to the same tokens at the frontier model's
// price; shadow runs compared with what ran; the per-turn choices counted. Pure.
import { describe, expect, it } from 'vitest';
import { frontierModelOf, routingSavings, ROUTING_SAVINGS, type RoutedJob } from '../../src/domain/routing-savings.ts';
import { estimatedCostUsd, type TokenLedgerEntry } from '../../src/domain/token-usage.ts';

const AT = '2026-12-02T10:00:00.000Z';
const row = (jobId: string, model: string, o: Partial<TokenLedgerEntry> = {}): TokenLedgerEntry => ({
  jobId, session: `s-${jobId}-${model}`, model, readAt: AT, last: AT, turns: 1, input: 10_000, output: 2000, cacheRead: 0, cacheWrite: 0, ...o,
});
const cost = (model: string, input = 10_000, output = 2000): number => estimatedCostUsd(model, { input, output, cacheRead: 0, cacheWrite: 0 })!;
const OPUS = 'claude-opus-5-5', SONNET = 'claude-sonnet-5-5';

describe('the routing savings (issue #3020 part 7)', () => {
  it('prices a routed job\'s tokens at the frontier model, next to what it cost', () => {
    const routed: Record<string, RoutedJob> = { a: { frontier: OPUS, title: 'Paint the shed', repo: 'octo/shed' }, b: { frontier: OPUS } };
    const s = routingSavings([row('a', SONNET), row('b', OPUS), row('x', SONNET)], (id) => routed[id], []);
    expect(s.jobs).toBe(2);
    expect(s.actualUsd).toBeCloseTo(cost(SONNET) + cost(OPUS), 12);
    expect(s.frontierUsd).toBeCloseTo(2 * cost(OPUS), 12);
    expect(s.savingUsd).toBeCloseTo(cost(OPUS) - cost(SONNET), 12);
    expect(s.savingShare).toBeCloseTo((cost(OPUS) - cost(SONNET)) / (2 * cost(OPUS)), 12);
    expect(s.rows[0]).toMatchObject({ jobId: 'a', title: 'Paint the shed', repo: 'octo/shed', frontier: OPUS, models: [SONNET] });
    expect(s.rows[0]!.savingUsd).toBeCloseTo(cost(OPUS) - cost(SONNET), 12);
    expect(s.rows[1]).toMatchObject({ jobId: 'b', savingUsd: 0 });
  });

  it('counts a job whose frontier model has no price apart, out of the totals', () => {
    const s = routingSavings([row('a', SONNET), row('b', SONNET)], (id) => ({ frontier: id === 'a' ? 'no-such-model' : OPUS }), []);
    expect(s.jobs).toBe(2);
    expect(s.unpriced).toBe(1);
    expect(s.actualUsd).toBeCloseTo(cost(SONNET), 12);
    expect(s.rows.find((r) => r.jobId === 'a')).toMatchObject({ jobId: 'a' });
    expect(s.rows.find((r) => r.jobId === 'a')!.frontierUsd).toBeUndefined();
  });

  it('keeps the costliest savings first, at most the row limit', () => {
    const entries = Array.from({ length: ROUTING_SAVINGS.rows + 5 }, (_, i) => row(`j${i}`, SONNET, { output: 1000 + i }));
    const s = routingSavings(entries, () => ({ frontier: OPUS }), []);
    expect(s.jobs).toBe(ROUTING_SAVINGS.rows + 5);
    expect(s.rows).toHaveLength(ROUTING_SAVINGS.rows);
    expect(s.rows[0]!.jobId).toBe(`j${ROUTING_SAVINGS.rows + 4}`);
  });

  it('compares shadow runs with what ran, per strategy', () => {
    const routed: Record<string, RoutedJob> = {
      a: { frontier: OPUS, shadow: { strategy: 'escalation', model: SONNET, same: true } },
      b: { frontier: OPUS, shadow: { strategy: 'escalation', model: SONNET, same: false } },
      c: { frontier: OPUS, shadow: { strategy: 'escalation', model: SONNET, same: false, refused: true } },
      d: { frontier: OPUS, shadow: { strategy: 'fixed', model: 'no-such-model', same: false } },
    };
    const s = routingSavings([row('a', SONNET), row('b', OPUS), row('c', OPUS), row('d', OPUS)], (id) => routed[id], []);
    expect(s.shadow).toEqual([
      { strategy: 'escalation', runs: 3, same: 1, differ: 1, refused: 1, actualUsd: cost(OPUS), wouldUsd: cost(SONNET), unpriced: 0 },
      { strategy: 'fixed', runs: 1, same: 0, differ: 1, refused: 0, actualUsd: 0, wouldUsd: 0, unpriced: 1 },
    ]);
  });

  it('counts the per-turn choices by side and signal', () => {
    const s = routingSavings([], () => undefined, [{ side: 'efficient', signal: 'routine' }, { side: 'efficient', signal: 'routine' }, { side: 'frontier', signal: 'repeated-tool-errors' }]);
    expect(s.turns).toEqual({ efficient: 2, frontier: 1, signals: { routine: 2, 'repeated-tool-errors': 1 } });
    expect(s.jobs).toBe(0);
    expect(s.savingShare).toBeUndefined();
  });

  it('names a job\'s frontier model: the decision\'s, its stage\'s, else model routing\'s strong model', () => {
    const decision = { model: SONNET, budget: { jobTokens: 0, jobCostUsd: 0 }, why: [], fired: [], versions: { org: 1, user: 0 } };
    const route = { kind: 'code', size: 'small', risk: 'low', choice: 'cheap', model: 'sonnet', rule: 'default', why: '', budget: { jobTokens: 0, jobCostUsd: 0 } } as const;
    expect(frontierModelOf({ routingPolicy: { ...decision, models: { efficient: SONNET, frontier: 'opus' } } }, 'fable')).toBe(OPUS);
    expect(frontierModelOf({ routingPolicy: decision, modelRoute: route }, 'opus')).toBe(OPUS);
    expect(frontierModelOf({ modelRoute: route }, 'opus')).toBe(OPUS);
    expect(frontierModelOf({}, 'opus')).toBeUndefined();
    expect(frontierModelOf({ modelRoute: route }, '')).toBeUndefined();
  });
});
