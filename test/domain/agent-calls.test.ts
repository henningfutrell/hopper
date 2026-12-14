// The agent-call records' pure parts (issue #3317): the knobs over their defaults, and a dialogue held to the size cap.
import { describe, expect, it } from 'vitest';
import { agentCallSettingsOf, cappedDialogue, DEFAULT_AGENT_CALL_SETTINGS, isAgentCallSubsystem, oneTurnDialogue } from '../../src/domain/agent-calls.ts';

describe('the agent-call settings', () => {
  it('are on, 30 days and 1 MiB when none are kept, and a value out of bounds is the default', () => {
    expect(agentCallSettingsOf(undefined)).toEqual({ on: true, retentionDays: 30, maxRecordBytes: 1024 * 1024, archiveRetentionDays: 365, readLogRetentionDays: 365 });
    expect(agentCallSettingsOf({ on: false, retentionDays: 7, maxRecordBytes: 65536, archiveRetentionDays: 90, readLogRetentionDays: 60 })).toEqual({ on: false, retentionDays: 7, maxRecordBytes: 65536, archiveRetentionDays: 90, readLogRetentionDays: 60 });
    expect(agentCallSettingsOf({ retentionDays: 0, maxRecordBytes: 10, archiveRetentionDays: 0, readLogRetentionDays: 0 })).toEqual(DEFAULT_AGENT_CALL_SETTINGS);
  });
});

describe('a caller subsystem', () => {
  it('is a short name, with a qualifier after a colon', () => {
    for (const ok of ['room-watcher', 'questions', 'jev:intake-order', 'router:gate-router', 'plugin:my.plugin', 'job']) expect(isAgentCallSubsystem(ok)).toBe(true);
    for (const no of ['', 'Room', 'a b', 'plugin:', ':x']) expect(isAgentCallSubsystem(no)).toBe(false);
  });
});

describe('a dialogue at the size cap', () => {
  const turn = (i: number) => ({ index: i, prompt: `prompt ${i} ${'x'.repeat(500)}`, parts: [{ kind: 'text' as const, text: 'y'.repeat(500) }] });

  it('is kept whole when it fits', () => {
    const d = oneTurnDialogue('ask', 'answer');
    expect(cappedDialogue(d, 4096)).toBe(d);
  });

  it('keeps whole turns from the first while they fit, and is marked truncated', () => {
    const capped = cappedDialogue({ turns: [turn(0), turn(1), turn(2), turn(3)] }, 2500);
    expect(capped.truncated).toBe(true);
    expect(capped.turns.map((t) => t.index)).toEqual([0, 1]);
    expect(Buffer.byteLength(JSON.stringify(capped))).toBeLessThanOrEqual(2500);
  });

  it('keeps at least the first prompt, cut to fit', () => {
    const capped = cappedDialogue({ turns: [{ index: 0, prompt: 'p'.repeat(10_000), parts: [] }] }, 4096);
    expect(capped.turns).toHaveLength(1);
    expect(capped.turns[0]!.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(capped))).toBeLessThanOrEqual(4096);
  });
});
