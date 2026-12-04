// Signal wakes of a conductor (issue #3177 part 4, design.md "Conductors: Signal wakes"). A conductor names the entity links
// it watches (`wakeOnSignals`): `kind:ref`, one entity, or `kind:*`, any entity of a kind but a repository (a repository is
// too wide: every job of it is a Signal). A Signal (issue #3164) received after its last turn that names one is a change for
// it, as an event of a type it wakes on is — unless one of its own jobs (its turns', its workers') made the Signal, so its
// own work never wakes it. The change carries the Signal's summary only when its trust is `trusted` or `approved`, as a
// wake-on-change monitor's note does (signal-monitors.ts): any other Signal's text is from a source nobody vouched for. Pure.
import { parseSignalLink, type IntakeSignal, type SignalLink, type SignalLinkKind } from './signals.ts';

/** The most links a conductor watches. */
export const MAX_WAKE_ON_SIGNALS = 20;
/** The most of a Signal's summary a change keeps. */
export const SIGNAL_SUMMARY_CHARS = 300;

/** A Signal as a conductor's change: its id, the link it watched, its source, and its summary when vouched for. */
export interface SignalSeen { id: string; link: string; source: string; summary?: string }

/** A watched link as kept: lower case, no white space in its ref. */
const normal = (text: string): string => {
  const at = text.indexOf(':');
  return at < 0 ? text : `${text.slice(0, at)}:${text.slice(at + 1).replace(/\s+/g, '').toLowerCase()}`;
};

/** Why `watch` is no list of watched links, or undefined. */
export function signalWakeProblem(watch: readonly string[]): string | undefined {
  if (watch.length > MAX_WAKE_ON_SIGNALS) return `a conductor watches at most ${MAX_WAKE_ON_SIGNALS} Signal links`;
  for (const w of watch) {
    if (w === 'repo:*') return 'repo:* watches every repository: name one repository';
    if (!parseSignalLink(w)) return `${w} is no Signal link (kind:ref or kind:*, a kind of repo, issue, pull-request, merge-request, service, thread or incident)`;
  }
  const norm = watch.map(normal);
  const twice = watch.find((_, i) => norm.indexOf(norm[i]!) !== i);
  return twice === undefined ? undefined : `${twice} is named twice`;
}

/** The first link of `s` that `watch` names, as `kind:ref`, or undefined. */
export function watchesSignal(watch: readonly string[], s: Pick<IntakeSignal, 'links'>): string | undefined {
  const norm = watch.map(normal);
  for (const l of s.links) {
    const text = normal(`${l.kind}:${l.ref}`);
    if (norm.includes(text) || (l.kind !== 'repo' && norm.includes(`${l.kind}:*`))) return text;
  }
  return undefined;
}

/**
 * The changes of `signals`: each one `watch` names, received after `since`, that none of `ownJobs` made, oldest first.
 */
export function signalChanges(o: { signals: readonly IntakeSignal[]; watch: readonly string[]; since: string; ownJobs: ReadonlySet<string> }): { type: 'signal'; at: string; signal: SignalSeen }[] {
  const since = Date.parse(o.since);
  return o.signals
    .filter((s) => Date.parse(s.receivedAt) > since && !s.jobIds.some((j) => o.ownJobs.has(j)))
    .flatMap((s) => {
      const link = watchesSignal(o.watch, s);
      if (!link) return [];
      const vouched = s.trust === 'trusted' || s.trust === 'approved';
      return [{ type: 'signal' as const, at: s.receivedAt, signal: { id: s.id, link, source: `${s.sourceType} ${s.source}`, ...(vouched ? { summary: s.summary.replace(/\s+/g, ' ').slice(0, SIGNAL_SUMMARY_CHARS) } : {}) } }];
    })
    .sort((a, b) => a.at.localeCompare(b.at) || a.signal.id.localeCompare(b.signal.id));
}

/** The kinds whose Signals `watch` reads: each `kind:*`, and each one link. The store reads by link, or by kind for `*`. */
export function signalReads(watch: readonly string[]): ({ kind: SignalLinkKind } | { link: SignalLink })[] {
  return watch.map((w) => {
    const l = parseSignalLink(w)!;
    return l.ref === '*' ? { kind: l.kind } : { link: { kind: l.kind, ref: l.ref.replace(/\s+/g, '') } };
  });
}
