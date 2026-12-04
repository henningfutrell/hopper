// Signals (issue #3164, design.md "Signals"): intake records each item a source offers as a Signal, once per dedupe key, in the
// transaction that makes its job, and lists the job on it. The read answers the Signals and the groups that share a link.
// The Signal rules (part 4): a hot rule that applies to the kept Signal gives its job the waiting room's fast path. Issue #3175
// part 6: a new Signal makes the check of each wait on a link it names due at once (`dueSignalWaits`).
import type { JobSourceRef } from '../domain/types.ts';
import { signalMakesDue } from '../domain/signal-monitors.ts';
import { signalGroupsOf, signalOfItem, type IntakeSignal, type SignalGroup, type SignalLink } from '../domain/signals.ts';
import { DEFAULT_SIGNAL_RULES, signalRuleFor, type SignalRules } from '../domain/signal-rules.ts';
import { effectiveRoom } from '../domain/waiting-room.ts';
import type { EngineContext } from './context.ts';
import { nowIso } from './context.ts';
import { waitingRoomOf } from './waiting-room.ts';

/** The user's Signal rules: the setting, else none. */
export const signalRulesOf = (c: Pick<EngineContext, 'store'>): SignalRules => c.store.settings.getSignalRules() ?? DEFAULT_SIGNAL_RULES;

/**
 * Keep the Signal of an item at intake (a no-op for a key kept already), and list `jobId` on it; a hot rule that applies to the
 * kept Signal marks the job (`roomHot`). Inside the caller's tx.
 */
export function recordSignal(c: EngineContext, ref: JobSourceRef, priority: number, jobId: string): void {
  const draft = signalOfItem(ref, priority, effectiveRoom(waitingRoomOf(c), { source: ref }));
  const { rules } = signalRulesOf(c);
  const { signal, replayed } = c.store.signals.record({ ...draft, hot: draft.hot || signalRuleFor(rules, draft, 'hot') !== undefined }, `sig_${c.idGen()}`, nowIso(c));
  c.store.signals.linkJob(ref.key, jobId);
  if (!replayed) dueSignalWaits(c, signal);
  // The kept Signal, not the item: a delivery's Signal (part 3) keeps links and labels its item does not carry.
  const hot = signalRuleFor(rules, signal, 'hot');
  if (hot) c.store.jobs.update(jobId, { roomHot: hot.name });
}

/**
 * The fast path of a wait on the Signals about one entity link (issue #3175 part 6): each waiting job whose check waits on a
 * link `signal` names gets that check due now, so the wait checks' next pass (the next engine tick, on any hopper of the
 * database) tests it. It changes only when the check is due; the check decides, as at any other pass. The jobs it made due.
 */
export function dueSignalWaits(c: Pick<EngineContext, 'store' | 'clock'>, signal: IntakeSignal): string[] {
  const nowMs = c.clock.now().getTime(), at = nowIso(c);
  return c.store.tx(() => c.store.jobs.list({ status: ['waiting_on'] }).filter((j) => signalMakesDue(j, signal, nowMs)).map((j) => {
    c.store.jobs.update(j.id, { wait: { ...j.wait!, check: { ...j.wait!.check!, nextCheckAt: at } } });
    return j.id;
  }));
}

export interface SignalsView { signals: IntakeSignal[]; groups: SignalGroup[] }

export interface SignalCommands {
  /** The Signals, newest first (at most `limit`, default 100; with `link`, those that name it), and their groups. */
  signalsView(q?: { link?: SignalLink; limit?: number }): SignalsView;
  /** The Signal rules (part 4), and the default (none). */
  signalRulesView(): SignalRules & { defaults: SignalRules };
  /** Set the Signal rules (part 4): they apply at the next sync and to the next delivery. Recorded as `signal_rules.changed`. */
  setSignalRules(rules: SignalRules, by: string): SignalRules;
  /** A new Signal kept outside intake (a signed webhook's delivery): the fast path of the waits on its links (`dueSignalWaits`). */
  signalReceived(signal: IntakeSignal): void;
}

export function createSignalCommands(c: EngineContext): SignalCommands {
  return {
    signalsView(q = {}) {
      const signals = c.store.signals.list(q);
      return { signals, groups: signalGroupsOf([...signals].reverse()) };
    },
    signalReceived: (signal) => { dueSignalWaits(c, signal); },
    signalRulesView: () => ({ ...signalRulesOf(c), defaults: DEFAULT_SIGNAL_RULES }),
    setSignalRules(rules, by) {
      c.store.tx(() => {
        c.store.settings.setSignalRules(rules);
        c.store.events.append({ type: 'waiting_room.signal_rules_changed', data: { by, rules: rules.rules.length, approve: rules.rules.filter((r) => r.approve).length, hot: rules.rules.filter((r) => r.hot).length } });
      });
      c.trigger('waiting_room.signal_rules_changed');
      return rules;
    },
  };
}
