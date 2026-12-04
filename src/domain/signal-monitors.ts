// A wake-on-change monitor on the Signals about one thing (issue #3175 part 5, design.md "Wake-on-change monitors"): the
// Signals (issue #3164) that name one entity link — an incident, a service, a thread, an issue —, `on: signal <kind>:<ref>`.
// An alarm a signal source delivers, fired or cleared, is such a Signal. Each check reads the newest Signal that names the link
// from the hopper's own database and makes its fingerprint (monitors.ts `hash`, the hopper's, never a model's). A Signal
// received after the wait began wakes the job once; one from before it only moves the mark. Part 6, the fast path: a new Signal
// makes the check of each wait on a link it names due at once (`signalMakesDue`), so the next pass wakes the job, not the check
// minutes later. Pure.
import { hash, type MonitorMark, type MonitorOutcome } from './monitors.ts';
import type { IntakeSignal, SignalLink } from './signals.ts';
import type { Job } from './types.ts';

/** What a check observed: the newest Signal that names the link (its id; empty: none yet). */
export interface SignalObserved { signal: string }

export const isSignalObserved = (o: object | undefined): o is SignalObserved => o !== undefined && 'signal' in o;

/** The fingerprint of `o`. */
export const signalFingerprintOf = (o: SignalObserved): string => hash(['signal', o.signal]);

const linkText = (l: SignalLink): string => `${l.kind}:${l.ref}`;

/**
 * What the job is told of a new Signal: its id, its signal source and when it came; its summary only when its trust is
 * `trusted` or `approved`. Any other Signal's text is from a source nobody vouched for, and a person reads it in the waiting room.
 */
function told(s: IntakeSignal, link: SignalLink): string {
  const head = `a new Signal about ${linkText(link)} came: ${s.id} from ${s.sourceType} ${s.source} at ${s.receivedAt}`;
  return s.trust === 'trusted' || s.trust === 'approved' ? `${head}: ${s.summary}` : `${head}; its text is from an untrusted source, so a person reads it in the waiting room`;
}

/**
 * A check of a monitor on the Signals about `link`, for a wait that began at `sinceMs`, with the mark it kept: `newest`, the
 * newest Signal that names the link (undefined: none). The same fingerprint: not met. A new newest Signal received after the
 * wait began: met, once, also at the first check (the Signal is the hopper's own record, so it knows when it came). Else the
 * mark moves.
 */
export function signalMonitorOutcome(newest: IntakeSignal | undefined, link: SignalLink, mark: MonitorMark | undefined, sinceMs: number, nowMs: number): MonitorOutcome {
  const now: SignalObserved = { signal: newest?.id ?? '' };
  const fingerprint = signalFingerprintOf(now);
  const next: MonitorMark = { fingerprint, observed: now, observedAt: new Date(nowMs).toISOString() };
  if (mark?.fingerprint === fingerprint) return { met: false, result: `no new Signal about ${linkText(link)} (fingerprint ${fingerprint})` };
  if (!newest) return { met: false, result: `no Signal about ${linkText(link)} yet (fingerprint ${fingerprint})`, mark: next };
  if (Date.parse(newest.receivedAt) >= sinceMs) return { met: true, note: told(newest, link), mark: next };
  return { met: false, result: `the newest Signal about ${linkText(link)} came before the wait began (fingerprint ${fingerprint})`, mark: next };
}

/** A link's ref as the store reads it (store/signals.ts): no white space. */
const sameLink = (a: SignalLink, b: SignalLink): boolean => a.kind === b.kind && a.ref.replace(/\s+/g, '') === b.ref.replace(/\s+/g, '');

/**
 * The fast path (part 6): true when `job` waits, its wait check is on the Signals about a link `signal` names, and that check is
 * not due at `nowMs`. A wait with no check yet takes one due at once (`newCheck`), so it needs none.
 */
export function signalMakesDue(job: Pick<Job, 'status'> & { wait?: Job['wait'] }, signal: Pick<IntakeSignal, 'links'>, nowMs: number): boolean {
  const check = job.status === 'waiting_on' ? job.wait?.check : undefined;
  if (check?.condition.kind !== 'signal_received' || Date.parse(check.nextCheckAt) <= nowMs) return false;
  const { link } = check.condition;
  return signal.links.some((l) => sameLink(l, link));
}
