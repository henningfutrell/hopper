// Settings → Workflows (issue #3178 part 7, design.md "Workflows: pipeline and judge-and-verify"): the words a person reads
// for an instance, its steps and its verdicts, and the JSON a person types (a definition, a begin's input), read before a call.
// The daemon checks each definition again; this only says early that text is no JSON object.
import type { JudgeVerdict, WorkflowInstanceView } from '../../../src/domain/workflows.ts';

export type JsonObjectRead = { ok: true; value: Record<string, unknown> } | { ok: false; error: string };

/** The JSON object `text` holds; empty text is the empty object. */
export function jsonObjectOf(text: string): JsonObjectRead {
  if (text.trim() === '') return { ok: true, value: {} };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `not JSON: ${(e as Error).message}` };
  }
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? { ok: true, value: v as Record<string, unknown> } : { ok: false, error: 'not a JSON object' };
}

/** A saga step as a person reads it: `stage:build` → build, `round-2:judge` → round 2 judge. */
export function stepText(name: string): string {
  if (name.startsWith('stage:')) return name.slice('stage:'.length);
  const round = /^round-(\d+):(workers|judge)$/.exec(name);
  return round ? `round ${round[1]} ${round[2]}` : name;
}

/** Where an instance stands: its state, then its outcome or its error. */
export function instanceStateText(v: Pick<WorkflowInstanceView, 'state' | 'outcome' | 'error'>): string {
  const more = v.outcome ? v.outcome.replace('_', ' ') : v.error;
  return more ? `${v.state} · ${more}` : v.state;
}

/** A judge's verdict with its round and note. */
export const verdictText = (v: JudgeVerdict): string => `Round ${v.round}: ${v.verdict}${v.note ? ` — ${v.note}` : ''}`;

/** A blank definition to start from: a pipeline of one stage done as a job. */
export const NEW_DEFINITION = JSON.stringify({ kind: 'pipeline', name: 'my-workflow', stages: [{ name: 'first', runner: 'job', input: { brief: 'What the job does.' } }] }, null, 2);

/** The most versions of one name the daemon keeps (SAVED_MOST_VERSIONS in src/domain/workflows.ts, which the UI cannot import). */
export const SAVED_MOST_VERSIONS = 20;
