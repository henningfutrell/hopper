// The webhook form's event picker (issue #3345): the event types grouped by domain, a search over their names and
// summaries, select-all and clear for a group, and presets. Pure; tested from test/ui/event-picker.test.ts. The
// summaries come from ui/src/model/event-summaries.json (`npm run schemas`), passed in by the component.
import { EVENT_TYPES } from './event-types.ts';
import { EVENT_CHOICES } from './webhooks.ts';

/** One group of the picker: a domain (the part of the type before its dot) and its types, in EVENT_TYPES order. */
export interface EventGroup { domain: string; types: string[] }

/** The group of domains that name one event type only. */
export const OTHER_DOMAIN = 'other';

/** The domains people look for most, first; the rest follow by name, and "other" is last. */
const FIRST_DOMAINS = ['job', 'question', 'proposal', 'research', 'machine', 'auth', 'lane', 'update', 'source'];

export function domainOf(type: string): string {
  const dot = type.indexOf('.');
  return dot < 0 ? type : type.slice(0, dot);
}

/** The types grouped by domain. A domain of one type goes in "other", so the list stays short. */
export function eventGroups(types: readonly string[] = EVENT_TYPES): EventGroup[] {
  const byDomain = new Map<string, string[]>();
  for (const t of types) byDomain.set(domainOf(t), [...(byDomain.get(domainOf(t)) ?? []), t]);
  const groups: EventGroup[] = [];
  const other: string[] = [];
  for (const [domain, ts] of byDomain) {
    if (ts.length > 1) groups.push({ domain, types: ts });
    else other.push(...ts);
  }
  const rank = (d: string) => { const i = FIRST_DOMAINS.indexOf(d); return i < 0 ? FIRST_DOMAINS.length : i; };
  groups.sort((a, b) => rank(a.domain) - rank(b.domain) || a.domain.localeCompare(b.domain));
  if (other.length) groups.push({ domain: OTHER_DOMAIN, types: other });
  return groups;
}

/** Whether a type matches the search: every word of the query is in its name or its summary, case ignored. */
export function matchesQuery(type: string, summary: string | undefined, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${type} ${summary ?? ''}`.toLowerCase();
  return words.every((w) => text.includes(w));
}

/**
 * The groups with only the types that match the search; a group with none is left out. An empty query keeps all.
 * A type whose name matches comes before one whose summary only matches, and so does its group.
 */
export function filterGroups(groups: readonly EventGroup[], query: string, summaries: Readonly<Record<string, string>>): EventGroup[] {
  if (!query.trim()) return [...groups];
  const byName = (t: string) => (matchesQuery(t, undefined, query) ? 0 : 1);
  return groups
    .map((g) => ({ domain: g.domain, types: g.types.filter((t) => matchesQuery(t, summaries[t], query)).sort((a, b) => byName(a) - byName(b)) }))
    .filter((g) => g.types.length > 0)
    .sort((a, b) => byName(a.types[0]!) - byName(b.types[0]!));
}

/** Puts the order of the choices back: "*" first, then EVENT_TYPES order. */
function ordered(set: ReadonlySet<string>): string[] {
  return EVENT_CHOICES.filter((c) => set.has(c));
}

/** Select all (on) or clear (off) the given types. Selecting drops "*", as choosing one type does. */
export function setEvents(events: readonly string[], types: readonly string[], on: boolean): string[] {
  if (on) return ordered(new Set([...events.filter((e) => e !== '*'), ...types]));
  const drop = new Set(types);
  return events.filter((e) => !drop.has(e));
}

/** How many of the types the subscription gets: all of them with "*". */
export function selectedCount(events: readonly string[], types: readonly string[]): number {
  if (events.includes('*')) return types.length;
  const on = new Set(events);
  return types.filter((t) => on.has(t)).length;
}

/** A preset: a named set of events that a click adds to the selection ("Everything" is "*"). */
export interface EventPreset { id: string; label: string; description: string; events: string[] }

const NEEDS_A_PERSON = new Set([
  'auth.pending', 'job.wait_overdue', 'question.asked', 'proposal.asked', 'research.asked', 'handoff.opened',
  'vault.grant_asked', 'vault.credential_asked', 'vault.action_asked', 'vault.sandbox_requested',
  'source.request_opened', 'approval.confirmation_asked', 'work_item.person_asked',
]);
const FAILURE_ACTIONS = new Set(['oom_killed', 'core_dumped', 'heap_aborted', 'offline', 'unhealthy', 'event_loop_stalled', 'link_lost', 'grouped']);
const LIFECYCLE = new Set([
  'job.queued', 'job.accepted', 'job.rejected', 'job.claimed', 'job.started', 'job.finished', 'job.failed', 'job.cancelled',
  'job.requeued', 'job.parked', 'job.unparked', 'job.rerun', 'job.dismissed',
]);

function isFailure(type: string): boolean {
  const action = type.slice(type.indexOf('.') + 1);
  if (/(^|_)failed$|(^|_)failures$/.test(action)) return true;
  return FAILURE_ACTIONS.has(action) && (action !== 'grouped' || domainOf(type) === 'failure');
}

export const EVENT_PRESETS: readonly EventPreset[] = [
  { id: 'needs-a-person', label: 'Needs a person', description: 'questions, asks and approvals that wait for a person',
    events: EVENT_TYPES.filter((t) => t.endsWith('.escalated_to_human') || NEEDS_A_PERSON.has(t)) },
  { id: 'failures', label: 'Failures', description: 'jobs, machines and steps that failed', events: EVENT_TYPES.filter(isFailure) },
  { id: 'lifecycle', label: 'Lifecycle', description: 'a job from queued to its end', events: EVENT_TYPES.filter((t) => LIFECYCLE.has(t)) },
  { id: 'everything', label: 'Everything', description: 'every event, now and later (*)', events: ['*'] },
];

/** The selection with the preset added; "Everything" replaces it with "*". */
export function applyPreset(events: readonly string[], preset: EventPreset): string[] {
  if (preset.events.includes('*')) return ['*'];
  return setEvents(events, preset.events, true);
}
