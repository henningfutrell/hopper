// A job's transcript archive as its job view shows it (issue #3320): each manifest row in a few words. Pure.
import type { TranscriptArchiveEntry } from './wire';

/** What the row is: the job agent's session, its subagents, a supporting call of a subsystem, or a run of another job. */
export function entryTitle(e: TranscriptArchiveEntry): string {
  if (e.kind === 'session') return 'Job agent session';
  if (e.kind === 'subagents') return 'Subagents of the job agent';
  if (e.kind === 'run') return `Run of job ${e.jobId ?? '?'} (${e.caller.subsystem})`;
  return `Supporting call: ${e.caller.subsystem}`;
}

/** Who answered: the model it used, else the one it asked for, with its harness. */
export function entryCallee(e: TranscriptArchiveEntry): string {
  const model = e.callee.model ?? e.callee.requestedModel;
  return [e.callee.harness, model].filter(Boolean).join(' · ') || '—';
}

/** Its tokens and cost, where known. */
export function entryUse(e: TranscriptArchiveEntry): string {
  if (!e.use) return '—';
  const tokens = e.use.input + e.use.output + e.use.cacheRead + e.use.cacheWrite;
  return `${tokens.toLocaleString('en-US')} tokens${e.use.costUsd !== undefined ? ` · $${e.use.costUsd.toFixed(4)}` : ''}`;
}
