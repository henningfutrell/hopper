// Spend by caller and class, the pure part (issue #3321): the supporting records as rows beside the ledger's, a helper run's
// record left out, a record with no use marked unknown and counted apart, never as zero; each row's caller and class; a
// print run's use read from the CLI's JSON result.
import { describe, expect, it } from 'vitest';
import { printCallUse } from '../../src/domain/agent-calls.ts';
import { callerOfRow, classOfRow, helperCallerOf, supportingRows, type SupportingSpend } from '../../src/domain/call-spend.ts';
import { sumTokenUse, tokenRollup, type TokenLedgerEntry } from '../../src/domain/token-usage.ts';
import { readDraft } from '../../src/drafting/providers.ts';

const AT = '2026-12-08T10:00:00.000Z';
const record = (id: string, subsystem: string, extra: Partial<SupportingSpend> = {}): SupportingSpend => ({ id, subsystem, startedAt: AT, model: 'claude-opus-5-5', ...extra });
const ledger: TokenLedgerEntry = { jobId: 'j1', session: 's1', readAt: AT, last: AT, model: 'claude-opus-5-5', turns: 3, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };

describe('supporting records as rows', () => {
  it('leaves out a helper run\'s record, marks a record with no use unknown, and keeps a reported cost', () => {
    const rows = supportingRows([
      record('a', 'questions:first', { jobId: 'j1', use: { input: 500_000, output: 0, cacheRead: 0, cacheWrite: 0 } }),
      record('b', 'jev:intake-order'),
      record('c', 'plugin:gate', { use: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0.25 } }),
      record('d', 'room-watcher', { jobId: 'w1' }),
      record('e', 'conductor:night', { jobId: 'c1' }),
    ]);
    expect(rows.map((r) => [r.jobId, r.call])).toEqual([
      ['j1', { id: 'a', caller: 'questions:first' }], ['', { id: 'b', caller: 'jev:intake-order', unknown: true }], ['', { id: 'c', caller: 'plugin:gate', costUsd: 0.25 }],
    ]);
    const t = sumTokenUse(rows);
    expect(t).toMatchObject({ input: 500_000, turns: 2, unknownCalls: 1 });
    // $4 a million input tokens for the level's call, the plugin's reported $0.25, and nothing for the unknown one.
    expect(t.costUsd).toBeCloseTo(2.25, 9);
    expect(sumTokenUse([ledger]).unknownCalls).toBeUndefined();
  });

  it('names each row\'s caller and class, a helper run\'s job as its helper\'s supporting call', () => {
    const helperOf = (id: string) => (id === 'w1' ? 'room-watcher' : undefined);
    const [call] = supportingRows([record('a', 'review:first', { jobId: 'j1' })]);
    expect([callerOfRow(ledger, helperOf), classOfRow(ledger, helperOf)]).toEqual(['job', 'job']);
    expect([callerOfRow({ ...ledger, jobId: 'w1' }, helperOf), classOfRow({ ...ledger, jobId: 'w1' }, helperOf)]).toEqual(['room-watcher', 'supporting']);
    expect([callerOfRow(call!, helperOf), classOfRow(call!, helperOf)]).toEqual(['review:first', 'supporting']);
    expect(helperCallerOf({ source: { labels: ['hopper:room-watcher'] } } as never)).toBe('room-watcher');
    expect(helperCallerOf({ source: { labels: ['hopper:conductor'] } } as never, 'conductor:night')).toBe('conductor:night');
    expect(helperCallerOf({ source: { labels: ['hopper:conductor'] } } as never)).toBe('conductor');
    expect(helperCallerOf({ source: { labels: ['hopper:conductor-worker'] } } as never)).toBeUndefined();
  });

  it('groups by class and caller to the total; a job group leaves a call with no job as (none), and counts no such job', () => {
    const rows = [ledger, ...supportingRows([record('a', 'questions:first', { jobId: 'j1', use: { input: 100, output: 0, cacheRead: 0, cacheWrite: 0 } }), record('b', 'jev:x')])];
    const facts = () => undefined;
    const classes = tokenRollup(rows, 'class', facts);
    expect(classes.map((r) => [r.key, r.jobs, r.unknownCalls])).toEqual([['job', 1, undefined], ['supporting', 1, 1]]);
    expect(classes.reduce((s, r) => s + r.costUsd, 0)).toBeCloseTo(sumTokenUse(rows).costUsd, 9);
    expect(tokenRollup(rows, 'job', facts).map((r) => [r.key, r.jobs])).toEqual([['j1', 1], ['(none)', 0]]);
    expect(tokenRollup(rows, 'caller', facts).map((r) => r.key).sort()).toEqual(['jev:x', 'job', 'questions:first']);
  });
});

describe('a print run\'s use', () => {
  const result = { total_cost_usd: 0.12, modelUsage: { 'claude-opus-5-5': { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 30, cacheCreationInputTokens: 40 } } };

  it('sums every model\'s counts and keeps the cost it said', () => {
    expect(printCallUse(result)).toEqual({ input: 10, output: 20, cacheRead: 30, cacheWrite: 40, costUsd: 0.12 });
    expect(printCallUse({ total_cost_usd: 0.5 })).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0.5 });
    expect(printCallUse({ result: 'no usage' })).toBeUndefined();
  });

  it('goes with a claude draft turn\'s answer', () => {
    expect(readDraft('claude', JSON.stringify({ ...result, structured_output: { title: 't' } }))).toEqual({ answer: { title: 't' }, model: 'claude-opus-5-5', use: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40, costUsd: 0.12 } });
  });
});
