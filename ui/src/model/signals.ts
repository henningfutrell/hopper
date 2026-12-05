// The Signals in the UI (issue #3164 part 7, design.md "Signals: the UI"): the words of a Signal's trust and its entity
// links, the groups of related Signals (Signal correlation) with the jobs of the waiting room a person can join into one,
// and the Signal rules form as a person edits it. Pure. The daemon checks the rules again (`signalRulesProblem`).
import type { SignalRule } from '../../../src/domain/signal-rules.ts';
import type { IntakeSignal, SignalGroup, SignalLink, SignalLinkKind, SignalTrust } from '../../../src/domain/signals.ts';
import type { RoomEntry, RoomScope } from '../../../src/domain/waiting-room.ts';

/** A Record of every trust, so one added in the daemon and not here fails the UI typecheck. */
export const TRUST_LABEL: Record<SignalTrust, string> = {
  trusted: 'trusted', approved: 'approved by a person', pending: 'waits for a person', unjudged: 'origin not judged', declined: 'declined',
};

/** A Record of every link kind: the words, and the order the rules form lists them. */
export const LINK_LABEL: Record<SignalLinkKind, string> = {
  repo: 'repository', issue: 'issue', 'pull-request': 'pull request', 'merge-request': 'merge request', service: 'service', thread: 'thread', incident: 'incident',
};
const LINK_KINDS = Object.keys(LINK_LABEL) as SignalLinkKind[];

/** A link as a person reads it: its kind's words, then its ref. */
export const linkText = (l: SignalLink): string => `${LINK_LABEL[l.kind]} ${l.ref}`;

/** A link as the Signals read's `link` filter takes it. */
export const linkParam = (l: SignalLink): string => `${l.kind}:${l.ref}`;

/** A signed webhook as the daemon answers it: where to send, and its secret's metadata, never its value. */
export interface SignalWebhookView {
  source: string; path: string; header: string;
  /** Part 8: the format of its deliveries, a Signal format instance's name (issue #3294 part 6), and who makes its secret (absent: the hopper's own). */
  format?: string; secretFrom?: 'hopper' | 'provider';
  /** Why its format does not run (issue #3294 part 6): it takes no delivery. */
  problem?: string;
  secret: { set: boolean; setBy?: string; setAt?: string; last4?: string };
}

/** A format's name as a person reads it, and what its signature header carries. */
export const FORMAT_NAMES: Record<string, { name: string; signature: string }> = {
  hopper: { name: 'The hopper\'s own JSON', signature: 'sha256=<HMAC-SHA256 of the body>' },
  sentry: { name: 'Sentry alerts', signature: '<HMAC-SHA256 of the body, hex>' },
  pagerduty: { name: 'PagerDuty incidents', signature: 'v1=<HMAC-SHA256 of the body>' },
  cloudwatch: { name: 'CloudWatch alarms (EventBridge)', signature: '<the signing secret, as the API destination\'s API key>' },
  dynatrace: { name: 'Dynatrace problems', signature: '<the signing secret, as a custom header>' },
  slack: { name: 'Slack mentions (Events API)', signature: 'v0=<HMAC-SHA256 of v0:timestamp:body>' },
  teams: { name: 'Teams messages (outgoing webhook)', signature: 'HMAC <HMAC-SHA256 of the body, base64>' },
  zoom: { name: 'Zoom meeting summaries', signature: 'v0=<HMAC-SHA256 of v0:timestamp:body>' },
  transcript: { name: 'Meeting notes and transcripts', signature: 'sha256=<HMAC-SHA256 of the body>' },
};

/** One group of related Signals: the shared link, its Signals, its jobs that wait in the room, and the join a person can make. */
export interface GroupRow { link: SignalLink; signals: IntakeSignal[]; roomJobIds: string[]; join?: { into: string; jobIds: string[] } }

/**
 * The groups, each with its Signals and the jobs they made that wait in the room, in the room order. A job joined already
 * joins nothing again. The join goes into the job of the group that others are joined into already, else the first one in
 * the room order; none when fewer than two jobs are left.
 */
export function groupRows(signals: readonly IntakeSignal[], groups: readonly SignalGroup[], room: readonly RoomEntry[]): GroupRow[] {
  const byId = new Map(signals.map((s) => [s.id, s]));
  return groups.map((g) => {
    const members = g.signalIds.map((id) => byId.get(id)).filter((s): s is IntakeSignal => s !== undefined);
    const made = new Set(members.flatMap((s) => s.jobIds));
    const free = room.filter((j) => made.has(j.jobId) && !j.joinedInto).map((j) => j.jobId);
    const into = free.find((id) => room.some((j) => j.joinedInto === id)) ?? free[0];
    const rest = free.filter((id) => id !== into);
    return { link: g.link, signals: members, roomJobIds: free, ...(into && rest.length ? { join: { into, jobIds: rest } } : {}) };
  });
}

/** One rule as a person edits it: the lists and the least priority as text; `scope` empty, every Signal. */
export interface RuleDraft { name: string; scope: RoomScope | ''; target: string; labels: string; links: string; minPriority: string; approve: boolean; hot: boolean }

export const ruleDraftOf = (r: SignalRule): RuleDraft => ({
  name: r.name, scope: r.scope ?? '', target: r.target ?? '', labels: (r.labels ?? []).join(', '), links: (r.links ?? []).join(', '),
  minPriority: r.minPriority === undefined ? '' : String(r.minPriority), approve: r.approve, hot: r.hot,
});

const listOf = (text: string): string[] => text.split(',').map((p) => p.trim()).filter((p) => p !== '');

/** The rules a form sends, or what is wrong with it. An empty field is not set. */
export function rulesOf(drafts: readonly RuleDraft[]): { ok: true; rules: SignalRule[] } | { ok: false; error: string } {
  const rules: SignalRule[] = [];
  const names = new Set<string>();
  for (const d of drafts) {
    const name = d.name.trim(), target = d.target.trim();
    if (!name) return { ok: false, error: 'Each rule needs a name.' };
    if (names.has(name.toLowerCase())) return { ok: false, error: `Two rules are named ${name.toLowerCase()}.` };
    names.add(name.toLowerCase());
    if (!d.approve && !d.hot) return { ok: false, error: `Rule ${name} does nothing: let it approve, make the work hot, or both.` };
    if ((d.scope === '') !== (target === '')) return { ok: false, error: `Rule ${name}: a scope needs a target, and a target a scope.` };
    if (d.scope === 'repo' && !/^[\w.-]+\/[\w.-]+$/.test(target)) return { ok: false, error: `Rule ${name}: a repository target is owner/name.` };
    const labels = listOf(d.labels), links = listOf(d.links);
    const bad = links.find((k) => !LINK_KINDS.includes(k as SignalLinkKind));
    if (bad) return { ok: false, error: `Rule ${name}: ${bad} is no link kind. The kinds are ${LINK_KINDS.join(', ')}.` };
    const min = d.minPriority.trim() === '' ? undefined : Number(d.minPriority);
    if (min !== undefined && (!Number.isInteger(min) || min < 0 || min > 100)) return { ok: false, error: `Rule ${name}: the least priority is a whole number from 0 to 100.` };
    // As the daemon: a rule that approves every Signal of every source would let any sender start jobs.
    if (d.approve && !d.scope && !labels.length && !links.length && min === undefined) return { ok: false, error: `Rule ${name} approves: give it a scope or a condition.` };
    rules.push({
      name, ...(d.scope ? { scope: d.scope, target } : {}), ...(labels.length ? { labels } : {}), ...(links.length ? { links: links as SignalLinkKind[] } : {}),
      ...(min !== undefined ? { minPriority: min } : {}), approve: d.approve, hot: d.hot,
    });
  }
  return { ok: true, rules };
}
