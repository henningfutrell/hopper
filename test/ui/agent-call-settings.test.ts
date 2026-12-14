// The agent-call record settings form (issue #3317): what a save sends, only the fields that changed, the size cap in KiB as
// bytes, and why a value cannot be saved; the transcript archives' retention (issue #3320) and the read log's (issue #3323).
import { describe, expect, it } from 'vitest';
import { agentCallSettingsPatch } from '../../ui/src/model/agent-calls.ts';

const saved = { on: true, retentionDays: 30, maxRecordBytes: 1024 * 1024, archiveRetentionDays: 365, readLogRetentionDays: 365 };

describe('the agent-call settings form', () => {
  it('sends only what changed, the cap in bytes', () => {
    expect(agentCallSettingsPatch(saved, { on: true, retentionDays: '30', maxKib: '1024', archiveDays: '365', readLogDays: '365' })).toEqual({ ok: true });
    expect(agentCallSettingsPatch(saved, { on: false, retentionDays: '7', maxKib: '64', archiveDays: '365', readLogDays: '365' })).toEqual({ ok: true, patch: { on: false, retentionDays: 7, maxRecordBytes: 65536 } });
    expect(agentCallSettingsPatch(saved, { on: true, retentionDays: '30', maxKib: '1024', archiveDays: '90', readLogDays: '365' })).toEqual({ ok: true, patch: { archiveRetentionDays: 90 } });
    expect(agentCallSettingsPatch(saved, { on: true, retentionDays: '30', maxKib: '1024', archiveDays: '365', readLogDays: '30' })).toEqual({ ok: true, patch: { readLogRetentionDays: 30 } });
  });

  it('says why a value cannot be saved', () => {
    expect(agentCallSettingsPatch(saved, { on: true, retentionDays: '0', maxKib: '1024', archiveDays: '365', readLogDays: '365' })).toEqual({ ok: false, error: 'Keep records for 1 to 3650 days.' });
    expect(agentCallSettingsPatch(saved, { on: true, retentionDays: '30', maxKib: '2', archiveDays: '365', readLogDays: '365' })).toEqual({ ok: false, error: 'A record holds 4 to 16384 KiB of dialogue.' });
    expect(agentCallSettingsPatch(saved, { on: true, retentionDays: '30', maxKib: '1024', archiveDays: '0', readLogDays: '365' })).toEqual({ ok: false, error: 'Keep transcript archives for 1 to 3650 days.' });
    expect(agentCallSettingsPatch(saved, { on: true, retentionDays: '30', maxKib: '1024', archiveDays: '365', readLogDays: '0' })).toEqual({ ok: false, error: 'Keep the read log for 1 to 3650 days.' });
  });
});
