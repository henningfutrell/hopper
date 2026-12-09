// The agent-call record settings (issue #3317) as Settings edits them: the patch a save sends, only the fields that changed,
// the size cap in KiB as bytes, and why a value cannot be saved. Pure.

export interface AgentCallSettings { on: boolean; retentionDays: number; maxRecordBytes: number }

export const KIB = 1024;

/** The patch of the draft over the saved settings, or why it cannot be saved; no patch: nothing changed. */
export function agentCallSettingsPatch(saved: AgentCallSettings, draft: { on: boolean; retentionDays: string; maxKib: string }): { ok: true; patch?: Partial<AgentCallSettings> } | { ok: false; error: string } {
  const days = Number(draft.retentionDays), kib = Number(draft.maxKib);
  if (!Number.isInteger(days) || days < 1 || days > 3650) return { ok: false, error: 'Keep records for 1 to 3650 days.' };
  if (!Number.isInteger(kib) || kib < 4 || kib > 16 * KIB) return { ok: false, error: 'A record holds 4 to 16384 KiB of dialogue.' };
  const patch: Partial<AgentCallSettings> = {
    ...(draft.on !== saved.on ? { on: draft.on } : {}), ...(days !== saved.retentionDays ? { retentionDays: days } : {}), ...(kib * KIB !== saved.maxRecordBytes ? { maxRecordBytes: kib * KIB } : {}),
  };
  return Object.keys(patch).length ? { ok: true, patch } : { ok: true };
}
