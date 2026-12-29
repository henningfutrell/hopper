// The Financials view's work units (issue #3022 part 11, design.md "Financials"): a unit's line and the inputs its hover
// shows, and the text a person edits in Settings — one unit a line, `name=outcome` or `name=outcome:kind+kind`, the CLI's
// form —, read back as units or refused with why. The daemon checks the units again. Pure.
import type { WorkOutcome, WorkUnit, WorkUnitTokens } from './wire.ts';
import { tokens } from './financials.ts';

export const OUTCOME_CHOICES = ['pull_request_merged', 'job_finished', 'issue_closed'] as const satisfies readonly WorkOutcome[];
const KIND_CHOICES = ['code', 'research', 'proposal', 'tend'] as const satisfies readonly WorkUnit['kinds'][number][];
export const OUTCOME_WORDS: Record<WorkOutcome, string> = { pull_request_merged: 'A pull request merged', job_finished: 'A job finished', issue_closed: 'An issue closed' };
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._()/-]{0,39}$/u;

/** One unit in a line: its median and worst decile per unit, how many were done and their tokens. */
export function workUnitLine(u: WorkUnitTokens): string {
  if (!u.spread) return `${u.name}: none done in this range`;
  return `${u.name}: median ${tokens(u.spread.median)} per unit · worst decile ${tokens(u.spread.worstDecile)} · ${u.count} done, ${tokens(u.tokens)} in all`;
}

/** What a unit counts, and the inputs of its spread, for a hover. */
export function workUnitTitle(u: WorkUnitTokens): string {
  const what = `${OUTCOME_WORDS[u.outcome]}, by jobs of ${u.kinds.length === 0 ? 'any kind of work' : `the kinds ${u.kinds.join(' or ')}`}.`;
  const s = u.spread;
  const spread = s ? ` ${s.count} done: mean ${tokens(s.mean)}, median ${tokens(s.median)}, worst decile ${tokens(s.worstDecile)} (the 90th percentile).` : ' None done in this range.';
  return `${what}${spread} Each counts every token of the jobs that did it, at any time.`;
}

/** The units as the text a person edits, one a line. */
export const unitsToText = (units: readonly WorkUnit[]): string => units.map((u) => `${u.name}=${u.outcome}${u.kinds.length > 0 ? `:${u.kinds.join('+')}` : ''}`).join('\n');

/** The text a person edited, as units; refused with why. */
export function unitsFromText(text: string): { ok: true; units: WorkUnit[] } | { ok: false; error: string } {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length > 10) return { ok: false, error: 'at most 10 work units' };
  const units: WorkUnit[] = [];
  for (const line of lines) {
    const m = /^([^=]+)=([^:]+)(?::(.+))?$/.exec(line);
    const name = m?.[1]!.trim() ?? '', outcome = m?.[2]!.trim() ?? '', kinds = m?.[3]?.split('+').map((k) => k.trim()) ?? [];
    if (!m || !NAME.test(name)) return { ok: false, error: `"${line}": write name=outcome or name=outcome:kind+kind` };
    if (!(OUTCOME_CHOICES as readonly string[]).includes(outcome)) return { ok: false, error: `"${outcome}" is no outcome (${OUTCOME_CHOICES.join(', ')})` };
    const bad = kinds.find((k) => !(KIND_CHOICES as readonly string[]).includes(k));
    if (bad !== undefined) return { ok: false, error: `"${bad}" is no kind of work (${KIND_CHOICES.join(', ')})` };
    if (units.some((u) => u.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: `the name "${name}" is there twice` };
    units.push({ name, outcome: outcome as WorkOutcome, kinds: KIND_CHOICES.filter((k) => kinds.includes(k)) });
  }
  return { ok: true, units };
}
