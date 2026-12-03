// The usage events as a person reads them (issue #3019, part 3): how a job's harness is metered, the model it asked for
// next to the models it ran, one line per model call on the job view, and the usage event settings' draft in Settings.
import { describe, expect, it } from 'vitest';
import { eventCells, meteringLine, routingLine, usageEventSettingsPatch } from '../../ui/src/model/usage-events.ts';
import type { UsageEvent } from '../../ui/src/model/wire.ts';

const EVENT: UsageEvent = {
  id: 'req_1', jobId: 'j1', session: 's1', harness: 'claude-code', source: 'log', readAt: '2026-12-02T10:00:00.000Z', at: '2026-12-02T09:30:05.000Z',
  model: 'claude-opus-5-5', input: 1200, output: 340, cacheRead: 52_000, cacheWrite: 800, reasoning: 0, durationMs: 4200, toolCalls: 2, costUsd: 0.0234567,
};

describe('usage events on the job view', () => {
  it('says how the job is metered, and that an unmetered job\'s use is not known, not zero', () => {
    expect(meteringLine({ metered: true, harness: 'claude-code', sources: ['log'] })).toBe('Read from Claude Code\'s session log.');
    expect(meteringLine({ metered: true, harness: 'codex', sources: ['print'] })).toBe('Read from Codex\'s print-mode answer.');
    expect(meteringLine({ metered: true, harness: 'claude-code', sources: ['log', 'otel'] })).toBe('Read from Claude Code\'s session log and OpenTelemetry export.');
    expect(meteringLine({ metered: false, why: 'no harness adapter reads the test executor yet' }))
      .toBe('Unmetered: no harness adapter reads the test executor yet. Its use is not known; it is not zero.');
  });

  it('puts the model asked for next to the models that ran, and flags a difference', () => {
    expect(routingLine({ served: [], differs: false })).toBeUndefined();
    expect(routingLine({ requested: 'claude-opus-5-5', served: ['claude-opus-5-5'], differs: false })).toEqual({ text: 'Asked for claude-opus-5-5 · ran claude-opus-5-5', differs: false });
    expect(routingLine({ served: ['codex:default'], differs: false })).toEqual({ text: 'Asked for the harness\'s default · ran codex:default', differs: false });
    expect(routingLine({ requested: 'claude-opus-5-5', served: ['claude-haiku-4-5', 'claude-opus-5-5'], differs: true }))
      .toEqual({ text: 'Asked for claude-opus-5-5 · ran claude-haiku-4-5, claude-opus-5-5 · a model ran that was not asked for: a fallback, an escalation or the harness\'s default', differs: true });
  });

  it('shows each model call in a row: time, model, tokens, cost and duration', () => {
    expect(eventCells(EVENT)).toEqual({ at: '09:30:05', model: 'claude-opus-5-5', tokens: '1.2k in · 340 out · 52k cache read · 800 cache write', cost: '$0.0235', took: '4.2 s', tools: '2' });
    const bare: UsageEvent = { ...EVENT, at: undefined, durationMs: undefined, toolCalls: undefined, costUsd: undefined, reasoning: 900 };
    expect(eventCells(bare)).toEqual({ at: '10:00:00', model: 'claude-opus-5-5', tokens: '1.2k in · 340 out · 52k cache read · 800 cache write · 900 reasoning', cost: 'no price', took: '', tools: '' });
  });
});

describe('the usage event settings draft', () => {
  const view = { off: [], retentionDays: 90, receiver: [], proxy: [] };
  it('sends only what changed', () => {
    expect(usageEventSettingsPatch(view, { off: [], retentionDays: '90', receiver: [], proxy: [] })).toEqual({ ok: true, patch: undefined });
    expect(usageEventSettingsPatch(view, { off: ['codex'], retentionDays: '90', receiver: [], proxy: [] })).toEqual({ ok: true, patch: { off: ['codex'] } });
    expect(usageEventSettingsPatch(view, { off: [], retentionDays: '30', receiver: [], proxy: [] })).toEqual({ ok: true, patch: { retentionDays: 30 } });
    expect(usageEventSettingsPatch(view, { off: [], retentionDays: '90', receiver: ['claude-code'], proxy: [] })).toEqual({ ok: true, patch: { receiver: ['claude-code'] } });
    expect(usageEventSettingsPatch(view, { off: [], retentionDays: '90', receiver: [], proxy: ['opencode'] })).toEqual({ ok: true, patch: { proxy: ['opencode'] } });
  });
  it('refuses a retention that is not a whole number of days from 1 to 3650', () => {
    for (const bad of ['0', '1.5', '', '4000', 'x']) expect(usageEventSettingsPatch(view, { off: [], retentionDays: bad, receiver: [], proxy: [] })).toEqual({ ok: false, error: 'Retention: a whole number of days from 1 to 3650' });
  });
});
