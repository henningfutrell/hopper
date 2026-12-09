// The agent-call record settings (issue #3317) as Settings edits them: the patch a save sends, only the fields that changed,
// the size cap in KiB as bytes, and why a value cannot be saved; the transcript archives' retention too (issue #3320). Pure.

export interface AgentCallSettings { on: boolean; retentionDays: number; maxRecordBytes: number; archiveRetentionDays: number }

export const KIB = 1024;

/** The patch of the draft over the saved settings, or why it cannot be saved; no patch: nothing changed. */
export function agentCallSettingsPatch(saved: AgentCallSettings, draft: { on: boolean; retentionDays: string; maxKib: string; archiveDays: string }): { ok: true; patch?: Partial<AgentCallSettings> } | { ok: false; error: string } {
  const days = Number(draft.retentionDays), kib = Number(draft.maxKib), archiveDays = Number(draft.archiveDays);
  if (!Number.isInteger(days) || days < 1 || days > 3650) return { ok: false, error: 'Keep records for 1 to 3650 days.' };
  if (!Number.isInteger(kib) || kib < 4 || kib > 16 * KIB) return { ok: false, error: 'A record holds 4 to 16384 KiB of dialogue.' };
  if (!Number.isInteger(archiveDays) || archiveDays < 1 || archiveDays > 3650) return { ok: false, error: 'Keep transcript archives for 1 to 3650 days.' };
  const patch: Partial<AgentCallSettings> = {
    ...(draft.on !== saved.on ? { on: draft.on } : {}), ...(days !== saved.retentionDays ? { retentionDays: days } : {}), ...(kib * KIB !== saved.maxRecordBytes ? { maxRecordBytes: kib * KIB } : {}),
    ...(archiveDays !== saved.archiveRetentionDays ? { archiveRetentionDays: archiveDays } : {}),
  };
  return Object.keys(patch).length ? { ok: true, patch } : { ok: true };
}
