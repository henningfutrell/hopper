// Signals (issue #3164, design.md "Signals"): intake records each item a source offers as a Signal, once per dedupe key, in the
// transaction that makes its job, and lists the job on it. The read answers the Signals and the groups that share a link.
import type { JobSourceRef } from '../domain/types.ts';
import { signalGroupsOf, signalOfItem, type IntakeSignal, type SignalGroup, type SignalLink } from '../domain/signals.ts';
import { effectiveRoom } from '../domain/waiting-room.ts';
import type { EngineContext } from './context.ts';
import { nowIso } from './context.ts';
import { waitingRoomOf } from './waiting-room.ts';

/** Keep the Signal of an item at intake (a no-op for a key kept already), and list `jobId` on it. Inside the caller's tx. */
export function recordSignal(c: EngineContext, ref: JobSourceRef, priority: number, jobId: string): void {
  const draft = signalOfItem(ref, priority, effectiveRoom(waitingRoomOf(c), { source: ref }));
  c.store.signals.record(draft, `sig_${c.idGen()}`, nowIso(c));
  c.store.signals.linkJob(ref.key, jobId);
}

export interface SignalsView { signals: IntakeSignal[]; groups: SignalGroup[] }

export interface SignalCommands {
  /** The Signals, newest first (at most `limit`, default 100; with `link`, those that name it), and their groups. */
  signalsView(q?: { link?: SignalLink; limit?: number }): SignalsView;
}

export function createSignalCommands(c: EngineContext): SignalCommands {
  return {
    signalsView(q = {}) {
      const signals = c.store.signals.list(q);
      return { signals, groups: signalGroupsOf([...signals].reverse()) };
    },
  };
}
