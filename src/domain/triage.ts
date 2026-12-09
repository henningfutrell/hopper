// Read-only triage (issue #3176 part 3, design.md "Read-only triage"): a person asks the hopper to summarize and rank
// request cards — untrusted issues and Signals (issue #3164) that wait in Intake — with no job. The same tool-less step as
// tool-less fencing reads each card's text, and writes a summary, what it left out, a rank and a reason. Nothing starts,
// nothing is approved, nothing is written to GitHub. A triage names the card's text by its request hash, so a card whose
// text changed shows no old triage. Pure.
import type { IntakeOutcome } from './intake.ts';
import type { SourceStatus } from './sources.ts';

/** How urgent the step judged a card, most urgent first. */
export const TRIAGE_RANKS = ['critical', 'high', 'medium', 'low'] as const;
export type TriageRank = typeof TRIAGE_RANKS[number];

/** A request card as triage reads it: its source, its key, the hash of its text, and the text. */
export interface TriageCard { source: string; key: string; hash: string; title: string; text: string; repo?: string }

/** One card's triage: the step's answer for the text whose hash is `hash`, or why it failed. */
export interface TriageEntry {
  source: string;
  key: string;
  hash: string;
  title: string;
  repo?: string;
  at: string;
  summary?: string;
  /** What the step left out of the summary, a few words each. */
  flags?: string[];
  rank?: TriageRank;
  /** Why that rank, in one sentence. */
  reason?: string;
  model?: string;
  error?: string;
}

/** What the tool-less step answers for one card, or why it could not. */
export type TriageAnswer = { summary: string; flags: string[]; rank: TriageRank; reason: string; model?: string } | { error: string };

/** The tool-less step for triage: the prompt in, the answer out. The `claude` CLI with no tools by default; a double in tests. */
export type TriageWriter = (prompt: string, signal: AbortSignal, site?: import('./agent-calls.ts').AgentCallSite) => Promise<TriageAnswer>;

/** The hopper keeps at most this many triages, the newest. */
export const TRIAGE_KEPT = 200;
/** A person asks for at most this many cards at once. */
export const TRIAGE_ASK_MAX = 50;

const cardsOf = (s: SourceStatus): IntakeOutcome[] => (Array.isArray(s.detail.intake) ? s.detail.intake as IntakeOutcome[] : []);

/** The request cards the sources list now, of `source` when named. */
export function requestCards(statuses: readonly SourceStatus[], source?: string): TriageCard[] {
  return statuses.filter((s) => source === undefined || s.name === source).flatMap((s) => cardsOf(s).flatMap((x) => (x.request
    ? [{ source: s.name, key: x.key, hash: x.request.hash, title: x.request.title, text: `title: ${x.request.title}\n\n${x.request.body}`, ...(x.repo ? { repo: x.repo } : {}) }]
    : [])));
}

/**
 * The cards of `source` a person asks to triage: each of `keys` that is a request card now, or every request card of the
 * source when `keys` is absent. Each key that is not one is skipped, with why.
 */
export function cardsToTriage(statuses: readonly SourceStatus[], source: string, keys?: readonly string[]): { cards: TriageCard[]; skipped: Record<string, string> } {
  const cards = requestCards(statuses, source);
  if (keys === undefined) return { cards, skipped: {} };
  const skipped: Record<string, string> = {};
  const picked: TriageCard[] = [];
  for (const key of new Set(keys)) {
    const card = cards.find((c) => c.key === key);
    if (card) picked.push(card);
    else skipped[key] = 'not a request card of this source now: only a card that waits for approval is triaged';
  }
  return { cards: picked, skipped };
}

const same = (a: Pick<TriageEntry, 'source' | 'key'>, b: Pick<TriageEntry, 'source' | 'key'>): boolean => a.source === b.source && a.key === b.key;

/** The kept triages with `entry` in place of the card's older one, newest first, at most TRIAGE_KEPT. */
export function keepTriage(kept: readonly TriageEntry[], entry: TriageEntry): TriageEntry[] {
  return [entry, ...kept.filter((e) => !same(e, entry))].slice(0, TRIAGE_KEPT);
}

/** Whether the card has a triage of its text as it is now that did not fail: then a new ask does not run the step again. */
export const triaged = (kept: readonly TriageEntry[], card: TriageCard): boolean =>
  kept.some((e) => same(e, card) && e.hash === card.hash && e.error === undefined);

const order = (e: TriageEntry): number => (e.rank === undefined ? TRIAGE_RANKS.length : TRIAGE_RANKS.indexOf(e.rank));

/**
 * The triage view: the kept triage of each request card the sources list now, of its text as it is now, ranked — the most
 * urgent first, a failed step last, the newest first within one rank. A card approved, declined or edited since is left out.
 */
export function triageView(kept: readonly TriageEntry[], cards: readonly TriageCard[]): TriageEntry[] {
  return kept.filter((e) => cards.some((c) => same(c, e) && c.hash === e.hash))
    .sort((a, b) => order(a) - order(b) || b.at.localeCompare(a.at));
}
