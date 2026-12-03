// Signal rules (issue #3164 part 4, design.md "Signals: rules"): the user's own rules for incoming Signals. A rule names
// where it applies (every Signal, or an organisation, a repository or a signal source, as the waiting room's `RoomScope`),
// what a Signal must hold (any of its labels, any of its link kinds, a least priority), and what it does: `approve` a signed
// webhook's pending Signal as a trusted rule, in place of a person, and `hot`, the waiting room's fast path for the job a
// Signal makes. A wait tag still wins over a hot rule. Pure.
import { ROOM_SCOPES, type RoomScope } from './waiting-room.ts';
import { SIGNAL_LINK_KINDS, type IntakeSignal, type SignalLinkKind } from './signals.ts';

/** One rule. `name`: unique, what the events and the room's reasons say. Each condition given must hold; none given: every Signal of its scope. */
export interface SignalRule {
  name: string;
  /** Where it applies: an organisation, a repository (`owner/name`) or a signal source by its name; absent: every Signal. */
  scope?: RoomScope;
  target?: string;
  /** The Signal carries one of these labels (case ignored). */
  labels?: string[];
  /** The Signal names an entity of one of these kinds. */
  links?: SignalLinkKind[];
  /** The Signal's priority is this or more. */
  minPriority?: number;
  /** Approve a signed webhook's pending Signal: its job is made at the next sync, with no person's Approve. */
  approve: boolean;
  /** The job the Signal makes takes the hot fast path, as if it carried the hot tag. */
  hot: boolean;
}

export interface SignalRules { rules: SignalRule[] }

export const DEFAULT_SIGNAL_RULES: SignalRules = { rules: [] };

/** The repository a Signal is about: its payload's, else its first repository link. */
const repoOf = (s: Pick<IntakeSignal, 'payload' | 'links'>): string | undefined =>
  s.payload.repo?.toLowerCase() ?? s.links.find((l) => l.kind === 'repo')?.ref;

/** Whether `rule` applies to `s`: its scope, then each condition it gives. */
export function ruleMatches(rule: SignalRule, s: Pick<IntakeSignal, 'source' | 'payload' | 'links' | 'priority'>): boolean {
  if (rule.scope) {
    const repo = repoOf(s), target = (rule.target ?? '').toLowerCase();
    const name = rule.scope === 'source' ? s.source.toLowerCase() : rule.scope === 'repo' ? repo : repo?.split('/')[0];
    if (name !== target) return false;
  }
  if (rule.labels?.length) {
    const wanted = new Set(rule.labels.map((l) => l.toLowerCase()));
    if (!(s.payload.labels ?? []).some((l) => wanted.has(l.toLowerCase()))) return false;
  }
  if (rule.links?.length && !s.links.some((l) => rule.links!.includes(l.kind))) return false;
  return rule.minPriority === undefined || s.priority >= rule.minPriority;
}

/** How narrow a scope is: a source's rule is read before a repository's, which is read before an organisation's, then every Signal's. */
const NARROW: Record<RoomScope | 'all', number> = { source: 0, repo: 1, org: 2, all: 3 };

/** The first rule that does `act` and applies to `s`, the narrowest scope first, then in the order kept; undefined: none. */
export function signalRuleFor(rules: readonly SignalRule[], s: Pick<IntakeSignal, 'source' | 'payload' | 'links' | 'priority'>, act: 'approve' | 'hot'): SignalRule | undefined {
  return [...rules].map((r, i) => ({ r, i })).filter(({ r }) => r[act] && ruleMatches(r, s))
    .sort((a, b) => NARROW[a.r.scope ?? 'all'] - NARROW[b.r.scope ?? 'all'] || a.i - b.i)[0]?.r;
}

/** What is wrong with rules a person sends, or undefined. */
export function signalRulesProblem(s: SignalRules): string | undefined {
  const names = new Set<string>();
  for (const r of s.rules) {
    if (r.name === '' || r.name.trim() !== r.name) return `a rule has a name with no spaces at its ends: "${r.name}"`;
    if (names.has(r.name.toLowerCase())) return `two rules are named ${r.name.toLowerCase()}`;
    names.add(r.name.toLowerCase());
    if (!r.approve && !r.hot) return `rule ${r.name} does nothing: set approve, hot or both`;
    if ((r.scope === undefined) !== (r.target === undefined || r.target === '')) return `rule ${r.name}: a scope needs a target, and a target a scope`;
    if (r.scope && !ROOM_SCOPES.includes(r.scope)) return `rule ${r.name}: the scope is one of ${ROOM_SCOPES.join(', ')}`;
    if (r.scope === 'repo' && !/^[\w.-]+\/[\w.-]+$/.test(r.target ?? '')) return `rule ${r.name}: a repository target is owner/name`;
    if ((r.labels ?? []).some((l) => l === '' || l.trim() !== l)) return `rule ${r.name}: a label has no spaces at its ends and is not empty`;
    if ((r.links ?? []).some((k) => !SIGNAL_LINK_KINDS.includes(k))) return `rule ${r.name}: a link kind is one of ${SIGNAL_LINK_KINDS.join(', ')}`;
    if (r.minPriority !== undefined && (!Number.isInteger(r.minPriority) || r.minPriority < 0 || r.minPriority > 100)) return `rule ${r.name}: minPriority is a whole number from 0 to 100`;
    // Approving every Signal of every source, with no condition, would let any sender start jobs: name where, or what.
    if (r.approve && !r.scope && !r.labels?.length && !r.links?.length && r.minPriority === undefined) return `rule ${r.name} approves: give it a scope or a condition`;
  }
  return undefined;
}
