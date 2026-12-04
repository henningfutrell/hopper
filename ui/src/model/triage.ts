// The triage view on Intake's request cards (issue #3176 part 21, design.md "Read-only triage"): the answer of
// GET /api/triage, the request cards of a source, the cards with no triage of their text as it is now, and each rank as a
// person reads it. Pure.
import type { IntakeOutcome } from '../../../src/domain/intake.ts';
import type { TriageEntry, TriageRank } from '../../../src/domain/triage.ts';

export type { TriageEntry };

/** `GET /api/triage?source=`: the ranked triages of the source's request cards, and how many cards wait for the step. */
export interface TriageView { entries: TriageEntry[]; queued: number }

/** Whether `v` is that answer: a fake answers `{}` for a route it does not know. */
export const isTriageView = (v: unknown): v is TriageView =>
  typeof v === 'object' && v !== null && Array.isArray((v as TriageView).entries) && typeof (v as TriageView).queued === 'number';

/** A request card as the view needs it: its key and the hash of its text. */
export interface TriageCardRef { key: string; hash: string }

/** The source's request cards: each issue that waits for approval with its request. */
export const requestCardsOf = (items: readonly IntakeOutcome[]): TriageCardRef[] =>
  items.flatMap((x) => (x.action === 'approve' && x.request ? [{ key: x.key, hash: x.request.hash }] : []));

/** The keys of the cards with no triage of their text as it is now, or whose step failed: an ask runs the step for these. */
export const untriaged = (cards: readonly TriageCardRef[], entries: readonly TriageEntry[]): string[] =>
  cards.filter((c) => !entries.some((e) => e.key === c.key && e.hash === c.hash && e.error === undefined)).map((c) => c.key);

const RANK: Record<TriageRank, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };

/** The rank as a person reads it, or Failed when the step gave no answer. */
export const rankText = (e: TriageEntry): string => (e.rank === undefined ? 'Failed' : RANK[e.rank]);
