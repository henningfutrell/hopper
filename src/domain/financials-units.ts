// The work units an admin names (issue #3022 part 11, design.md "Financials"): a unit of work the hopper sees done — a pull
// request merged, a job finished, an issue closed —, maybe only when one of its jobs is of the work kinds the unit names,
// so cost reads per unit of work and not only per token. The financials settings' `workUnits`; read from a stored list,
// written and read as text (the CLI's `--work-units`); and the cost of each unit done in a range, with its spread. Pure.
import { WORK_KINDS, type WorkKind } from './model-routing.ts';
import type { Pricing } from './price-book.ts';
import { sumTokenUse, type TokenLedgerEntry } from './token-usage.ts';
import { spreadOf, tokensOf, type Spread } from './financials.ts';

/** What counts as one unit done: a pull request merged, a job finished, an issue (a work item's) closed. */
export const WORK_OUTCOMES = ['pull_request_merged', 'job_finished', 'issue_closed'] as const;
export type WorkOutcome = (typeof WORK_OUTCOMES)[number];
/** The event that records each outcome. */
export const OUTCOME_EVENTS = { pull_request_merged: 'job.pull_request_merged', job_finished: 'job.finished', issue_closed: 'work_item.issue_closed' } as const satisfies Record<WorkOutcome, string>;

/** A unit: its name, its outcome, and the work kinds one of its jobs must be of (none: any). */
export interface WorkUnit { name: string; outcome: WorkOutcome; kinds: WorkKind[] }

export const WORK_UNITS_MAX = 10;
/** A name: 1 to 40 letters, digits, spaces and `.`, `_`, `(`, `)`, `/`, `-`, starting with a letter or digit. */
export const WORK_UNIT_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._()/-]{0,39}$/u;

const unitOf = (v: unknown): WorkUnit | undefined => {
  const u = v as Partial<Record<keyof WorkUnit, unknown>> | undefined;
  const name = typeof u?.name === 'string' ? u.name.trim() : '';
  if (!WORK_UNIT_NAME.test(name) || !(WORK_OUTCOMES as readonly unknown[]).includes(u?.outcome)) return undefined;
  const kinds = Array.isArray(u?.kinds) ? WORK_KINDS.filter((k) => (u.kinds as unknown[]).includes(k)) : [];
  return { name, outcome: u!.outcome as WorkOutcome, kinds };
};

/** A stored list: each unit not valid dropped, a name already taken (in any case) dropped, at most ten. */
export function workUnitsOf(stored: unknown): WorkUnit[] {
  if (!Array.isArray(stored)) return [];
  const out: WorkUnit[] = [];
  for (const v of stored) {
    const u = unitOf(v);
    if (u && !out.some((x) => x.name.toLowerCase() === u.name.toLowerCase())) out.push(u);
  }
  return out.slice(0, WORK_UNITS_MAX);
}

/** The text form: `name=outcome` or `name=outcome:kind+kind`, the units joined by `; `. */
export const workUnitsText = (units: readonly WorkUnit[]): string =>
  units.map((u) => `${u.name}=${u.outcome}${u.kinds.length > 0 ? `:${u.kinds.join('+')}` : ''}`).join('; ');

/** Units from their text form; empty or `none`: no unit. Refused with why: a part not of the form, an unknown outcome or kind, a name twice. */
export function parseWorkUnits(text: string): { ok: true; units: WorkUnit[] } | { ok: false; error: string } {
  const parts = text.trim() === '' || text.trim() === 'none' ? [] : text.split(/[;\n]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length > WORK_UNITS_MAX) return { ok: false, error: `at most ${WORK_UNITS_MAX} work units` };
  const units: WorkUnit[] = [];
  for (const p of parts) {
    const m = /^([^=]+)=([^:]+)(?::(.+))?$/.exec(p);
    const name = m?.[1]!.trim() ?? '', outcome = m?.[2]!.trim() ?? '', kinds = m?.[3]?.split('+').map((k) => k.trim()) ?? [];
    if (!m || !WORK_UNIT_NAME.test(name)) return { ok: false, error: `"${p}": write name=outcome or name=outcome:kind+kind; a name is 1 to 40 letters, digits and spaces` };
    if (!(WORK_OUTCOMES as readonly string[]).includes(outcome)) return { ok: false, error: `"${outcome}" is no outcome (${WORK_OUTCOMES.join(', ')})` };
    const bad = kinds.find((k) => !(WORK_KINDS as readonly string[]).includes(k));
    if (bad !== undefined) return { ok: false, error: `"${bad}" is no kind of work (${WORK_KINDS.join(', ')})` };
    if (units.some((u) => u.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: `the name "${name}" is there twice` };
    units.push({ name, outcome: outcome as WorkOutcome, kinds: WORK_KINDS.filter((k) => kinds.includes(k)) });
  }
  return { ok: true, units };
}

/** One outcome done in the range: what it is (the pull request, the job, the issue) and the jobs that did it. */
export interface OutcomeDone { id: string; jobIds: string[] }

/**
 * A unit's cost in the range: how many were done, the cost and tokens of all of them — every ledger row of the jobs that
 * did each one, of any time —, and the spread of the cost per unit with its mean tokens; no spread when none was done.
 */
export type WorkUnitCost = WorkUnit & { count: number; costUsd: number; costKnown: boolean; tokens: number; spread?: Spread & { meanTokens: number } };

/** Each unit's cost, in the units' order. An outcome counts for a unit with kinds when one of its jobs is of one of them. */
export function workUnitCosts(units: readonly WorkUnit[], done: Record<WorkOutcome, readonly OutcomeDone[]>, entriesOf: (jobId: string) => readonly TokenLedgerEntry[], kindOf: (jobId: string) => string | undefined, pricing?: Pricing): WorkUnitCost[] {
  return units.map((u) => {
    const of = done[u.outcome].filter((d) => u.kinds.length === 0 || d.jobIds.some((j) => (u.kinds as readonly (string | undefined)[]).includes(kindOf(j))));
    const each = of.map((d) => sumTokenUse(d.jobIds.flatMap(entriesOf), pricing));
    const all = sumTokenUse(of.flatMap((d) => d.jobIds.flatMap(entriesOf)), pricing);
    const spread = spreadOf(each.map((t) => t.costUsd)), tokens = tokensOf(all);
    return { ...u, kinds: [...u.kinds], count: of.length, costUsd: all.costUsd, costKnown: all.costKnown, tokens, ...(spread ? { spread: { ...spread, meanTokens: tokens / of.length } } : {}) };
  });
}
