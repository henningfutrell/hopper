// The agent-call record settings (issue #3317) as Settings edits them: the patch a save sends, only the fields that changed,
// the size cap in KiB as bytes, and why a value cannot be saved; the transcript archives' retention too (issue #3320). The
// agent-call audit (issue #3322): its filters as a query string, its hash, and each record in a few words. Pure.
import type { AgentCallRecord } from './wire.ts';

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


/** The filters of the audit as the UI edits them: each a text, empty when not set. `job` is the API's `job`. */
export type AuditFilters = Record<'caller' | 'callee' | 'class' | 'project' | 'repo' | 'job' | 'issue' | 'outcome' | 'since' | 'until' | 'q', string>;
export const NO_FILTERS: AuditFilters = { caller: '', callee: '', class: '', project: '', repo: '', job: '', issue: '', outcome: '', since: '', until: '', q: '' };

/** The query string of the filters and the page's cursor, for GET /api/agent-calls; a time is sent as an ISO time. */
export function auditQuery(f: AuditFilters, cursor?: string): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) {
    const t = v.trim();
    if (!t) continue;
    q.set(k, (k === 'since' || k === 'until') && !Number.isNaN(Date.parse(t)) ? new Date(t).toISOString() : t);
  }
  if (cursor) q.set('cursor', cursor);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** What the hash after #agent-calls names: a job's calls (`job=<id>`), one record (its id), or nothing. */
export function auditSection(section: string): { job?: string; record?: string } {
  if (!section) return {};
  const raw = decodeURIComponent(section);
  return raw.startsWith('job=') ? { job: raw.slice(4) } : { record: raw };
}

/** Who answered: the model it used, else the one it asked for, with its harness, else its provider. */
export function callCallee(c: AgentCallRecord): string {
  const model = c.callee.model ?? c.callee.requestedModel;
  return [c.callee.harness ?? c.callee.provider, model].filter(Boolean).join(' · ') || '—';
}

/** Its tokens and cost, where known. */
export function callUse(c: AgentCallRecord): string {
  if (!c.use) return '—';
  const tokens = c.use.input + c.use.output + c.use.cacheRead + c.use.cacheWrite;
  return `${tokens.toLocaleString('en-US')} tokens${c.use.costUsd !== undefined ? ` · $${c.use.costUsd.toFixed(4)}` : ''}`;
}

/** Who acted for the caller. */
export function callActor(c: AgentCallRecord): string {
  const a = c.caller.actor;
  return a.kind === 'hopper' ? 'the hopper' : `${a.kind} ${a.id}`;
}
