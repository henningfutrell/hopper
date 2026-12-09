// Read-only triage (issue #3176 part 3, design.md "Read-only triage"): a person's ask to summarize and rank request cards
// runs the tool-less step for each card, one at a time, in the background, on the host that took the ask. Each answer is kept
// in the user's store (`triage`, the newest TRIAGE_KEPT) and recorded (`source.request_triaged`). It starts no job, approves
// nothing and writes nothing to GitHub. A card already triaged for its text as it is now is not asked again.
import type { Clock } from '../domain/ports.ts';
import type { UserStore } from '../domain/store.ts';
import type { SourceStatus } from '../domain/sources.ts';
import { cardsToTriage, keepTriage, requestCards, triaged, triageView, type TriageCard, type TriageEntry, type TriageWriter } from '../domain/triage.ts';
import { FENCE_TIMEOUT_MS } from './service.ts';
import { triagePrompt } from './triage-text.ts';

export interface TriageOptions {
  store: UserStore;
  clock: Clock;
  writer: TriageWriter;
  logger: { warn(line: string): void };
  /** The job sources' statuses as they are now: their request cards. */
  sources: () => readonly SourceStatus[];
}

/** What an ask answers: the cards queued, and each key skipped with why. */
export interface TriageAsked { queued: string[]; skipped: Record<string, string> }

export interface Triage {
  /** Queue the request cards of `source` named by `keys` (all of them when absent); undefined: no such source. */
  ask(source: string, keys?: readonly string[]): TriageAsked | undefined;
  /** The ranked triages of the request cards listed now, of `source` when named, and how many cards wait for the step. */
  view(source?: string): { entries: TriageEntry[]; queued: number };
  /** Resolves when no card waits. */
  idle(): Promise<void>;
  stop(): Promise<void>;
}

const ERROR_MAX = 300;

export function createTriage(o: TriageOptions): Triage {
  const { store } = o;
  const abort = new AbortController();
  const queue: TriageCard[] = [];
  let running: Promise<void> | undefined;
  const sameCard = (a: TriageCard, b: TriageCard): boolean => a.source === b.source && a.key === b.key && a.hash === b.hash;

  function keep(entry: TriageEntry): void {
    store.tx(() => {
      store.settings.setTriage(keepTriage(store.settings.getTriage(), entry));
      const { source, key, rank, flags, model, error } = entry;
      store.events.append({ type: 'source.request_triaged', data: { source, key, ...(rank ? { rank } : {}), ...(flags ? { flags: flags.length } : {}), ...(model ? { model } : {}), ...(error ? { error } : {}) } });
    });
  }

  async function triage(card: TriageCard): Promise<void> {
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(FENCE_TIMEOUT_MS)]);
    const answer = await o.writer(triagePrompt(card.text), signal, { ...(card.repo ? { scope: { repo: card.repo } } : {}) }).catch((e: unknown) => ({ error: (e as Error).message }));
    if (abort.signal.aborted) return;
    const base = { source: card.source, key: card.key, hash: card.hash, title: card.title, ...(card.repo ? { repo: card.repo } : {}), at: o.clock.now().toISOString() };
    if ('error' in answer) {
      keep({ ...base, error: answer.error.slice(0, ERROR_MAX) });
      o.logger.warn(`hopper: triage of ${card.key} failed: ${answer.error.slice(0, ERROR_MAX)}`);
      return;
    }
    keep({ ...base, summary: answer.summary, flags: answer.flags, rank: answer.rank, reason: answer.reason, ...(answer.model ? { model: answer.model } : {}) });
  }

  function start(): void {
    if (queue.length === 0 || abort.signal.aborted || running) return;
    running = drain().finally(() => { running = undefined; start(); });
  }

  async function drain(): Promise<void> {
    for (let card = queue[0]; card && !abort.signal.aborted; card = queue[0]) {
      await triage(card).catch((e: unknown) => o.logger.warn(`hopper: triage of ${card!.key} failed: ${(e as Error).message}`));
      queue.shift();
    }
  }

  return {
    ask(source, keys) {
      const statuses = o.sources();
      if (!statuses.some((s) => s.name === source)) return undefined;
      const { cards, skipped } = cardsToTriage(statuses, source, keys);
      const kept = store.settings.getTriage();
      const queued: string[] = [];
      for (const card of cards) {
        if (triaged(kept, card)) skipped[card.key] = 'triaged already for its text as it is now';
        else if (queue.some((q) => sameCard(q, card))) skipped[card.key] = 'waits for the triage step already';
        else { queue.push(card); queued.push(card.key); }
      }
      start();
      return { queued, skipped };
    },
    view(source) {
      return { entries: triageView(store.settings.getTriage(), requestCards(o.sources(), source)), queued: queue.filter((c) => source === undefined || c.source === source).length };
    },
    idle: async () => { while (running) await running; },
    async stop() {
      abort.abort();
      await running;
    },
  };
}
