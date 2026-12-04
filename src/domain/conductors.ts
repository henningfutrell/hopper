// Conductors (issue #3177, design.md "Conductors"): standing roles of the hopper, such as release readiness or ops triage,
// that are not one issue and one job. A conductor has a goal and a role, and is parked: no lane, no pane, no agent session.
// A turn — a short, look-only job — starts only when a change of a kind it wakes on came (at once, or at its heartbeat), or
// when a person wakes it. A heartbeat that sees no change records a quiet heartbeat and starts nothing. Its setting, that
// decision, and a turn's brief. Pure.

/** The routing label of every turn's job, beside the direct query's: a routing rule can send it to a seat. */
export const CONDUCTOR_TURN_LABEL = 'hopper:conductor';
/** The bounds of a heartbeat and of the wake gap, in minutes. */
export const HEARTBEAT_MINUTES = { min: 5, max: 10_080 } as const;
export const WAKE_GAP_MINUTES = { min: 1, max: 1_440 } as const;
/** A turn that has not ended after this long no longer holds the next one back. */
export const TURN_STALE_MS = 2 * 3_600_000;
/** The most event types a conductor wakes on, the most changes a brief lists, and the most of a report the trail keeps. */
export const MAX_WAKE_ON = 50;
export const BRIEF_CHANGES = 40;
export const REPORT_CHARS = 2_000;

/** What started a turn: a heartbeat that saw a change, a change as it came, or a person. */
export const CONDUCTOR_TRIGGERS = ['heartbeat', 'event', 'person'] as const;
export type ConductorTrigger = typeof CONDUCTOR_TRIGGERS[number];

/**
 * A conductor as a person sets it. `heartbeatMinutes`: how often it looks when nothing woke it. `wakeOn`: the event types that
 * are a change for it. `wakeOnEvent`: a change wakes it as it comes (else it waits for the heartbeat). `wakeGapMinutes`: the
 * least time between the starts of two turns that a change started. `harness` and `model`: what its turns use (absent: the
 * routing's choice).
 */
export interface ConductorInput {
  name: string;
  role: string;
  goal: string;
  enabled: boolean;
  heartbeatMinutes: number;
  wakeOn: string[];
  wakeOnEvent: boolean;
  wakeGapMinutes: number;
  harness?: string;
  model?: string;
}

/** A turn: its job, what started it, and when it started and ended. */
export interface ConductorTurn { jobId: string; trigger: ConductorTrigger; startedAt: string; endedAt?: string }

/** A conductor as the hopper keeps it: the setting, who made it, and where it stands. */
export interface Conductor extends ConductorInput {
  id: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** When it was last turned on: a change before that wakes nothing. */
  enabledAt?: string;
  lastTurn?: ConductorTurn;
  /** The last quiet heartbeat. */
  lastHeartbeatAt?: string;
  /** A person's wake not taken yet. */
  wakeAsked?: { by: string; at: string };
}

/** One entry of a conductor's trail: one of its events, newest first. */
export interface ConductorTrailEntry { type: string; at: string; jobId?: string; data: Record<string, unknown> }
export interface ConductorView { conductor: Conductor; trail: ConductorTrailEntry[] }

/** Off until a person turns it on. */
export const DEFAULT_CONDUCTOR: Omit<ConductorInput, 'name' | 'role' | 'goal'> = { enabled: false, heartbeatMinutes: 60, wakeOn: [], wakeOnEvent: true, wakeGapMinutes: 5 };

const trimmed = (s: string): boolean => s.trim() === s && s.length > 0;
const within = (n: number, b: { min: number; max: number }): boolean => Number.isInteger(n) && n >= b.min && n <= b.max;

/** Why `c` is no conductor's setting, or undefined. `known`: every event type. */
export function conductorProblem(c: ConductorInput, known: readonly string[]): string | undefined {
  if (!trimmed(c.name)) return 'a conductor needs a name, with no spaces at its ends';
  if (!c.goal.trim()) return 'a conductor needs a goal';
  if (!within(c.heartbeatMinutes, HEARTBEAT_MINUTES)) return `the heartbeat is ${HEARTBEAT_MINUTES.min} to ${HEARTBEAT_MINUTES.max} minutes`;
  if (!within(c.wakeGapMinutes, WAKE_GAP_MINUTES)) return `the wake gap is ${WAKE_GAP_MINUTES.min} to ${WAKE_GAP_MINUTES.max} minutes`;
  if (c.wakeOn.length > MAX_WAKE_ON) return `a conductor wakes on at most ${MAX_WAKE_ON} event types`;
  if (new Set(c.wakeOn).size !== c.wakeOn.length) return 'an event type is named twice';
  const unknown = c.wakeOn.find((t) => !known.includes(t));
  if (unknown) return `${unknown} is no event type`;
  // A conductor's own events never wake a conductor: two conductors would wake each other with no end.
  if (c.wakeOn.some((t) => t.startsWith('conductor.'))) return 'a conductor event wakes no conductor';
  return undefined;
}

/** A change as the hopper saw it: an event's type, when, and its job. */
export interface ChangeSeen { type: string; at: string; jobId?: string }

export type Wake = { kind: 'turn'; trigger: ConductorTrigger; event?: string; changes: ChangeSeen[] } | { kind: 'quiet' };

const latest = (...isos: (string | undefined)[]): number => Math.max(...isos.map((s) => (s ? Date.parse(s) : -Infinity)));

/**
 * What a check does now: undefined (stay parked), a quiet heartbeat, or a turn. Never a turn while one is at work (until it
 * is stale). A person's wake starts one at once. A change — an event of a type it wakes on, after it was turned on and after
 * its last turn started, not of its own turns' jobs — starts one as it comes (`wakeOnEvent`) or at the heartbeat, no sooner
 * than the wake gap after the last turn. The heartbeat with no change is quiet, and the next is a heartbeat later. `minuteMs`:
 * a minute (a test's is shorter).
 */
export function nextWake(o: { conductor: Conductor; events: readonly ChangeSeen[]; ownJobs: ReadonlySet<string>; now: Date; minuteMs?: number }): Wake | undefined {
  const c = o.conductor;
  if (!c.enabled) return undefined;
  const minute = o.minuteMs ?? 60_000;
  const now = o.now.getTime();
  const last = c.lastTurn;
  const started = last ? Date.parse(last.startedAt) : -Infinity;
  if (last && !last.endedAt && now - started < TURN_STALE_MS * (minute / 60_000)) return undefined;
  if (c.wakeAsked && Date.parse(c.wakeAsked.at) > started) return { kind: 'turn', trigger: 'person', changes: [] };
  const since = latest(last?.startedAt, c.enabledAt ?? c.createdAt);
  const changes = o.events.filter((e) => Date.parse(e.at) > since && c.wakeOn.includes(e.type) && !(e.jobId && o.ownJobs.has(e.jobId)));
  const gapOk = now - started >= c.wakeGapMinutes * minute;
  if (changes.length && c.wakeOnEvent) return gapOk ? { kind: 'turn', trigger: 'event', event: changes[0]!.type, changes } : undefined;
  if (now - latest(c.lastHeartbeatAt, last?.startedAt, c.enabledAt ?? c.createdAt) < c.heartbeatMinutes * minute) return undefined;
  if (!changes.length) return { kind: 'quiet' };
  return gapOk ? { kind: 'turn', trigger: 'heartbeat', changes } : undefined;
}

/**
 * The brief a turn's job gets: who it is, its goal, why it woke, the changes since its last turn, its last reports, and what
 * to answer. `lead`: a line before it all (a test's scripted op).
 */
export function conductorBrief(o: { conductor: Conductor; trigger: ConductorTrigger; event?: string; changes: readonly ChangeSeen[]; reports: readonly { at: string; report: string }[]; at: string; lead?: string }): string {
  const c = o.conductor;
  const why = o.trigger === 'person' ? 'a person woke you' : o.trigger === 'event' ? `a change came (${o.event})` : 'your heartbeat saw changes';
  return [
    ...(o.lead ? [o.lead] : []),
    `You are the hopper's standing conductor "${c.name}", role: ${c.role}. It is ${o.at}; ${why}.`,
    '', 'Your goal:', c.goal, '',
    `[changes] ${o.changes.length} since your last turn${o.changes.length > BRIEF_CHANGES ? ` (the first ${BRIEF_CHANGES})` : ''}:`,
    ...o.changes.slice(0, BRIEF_CHANGES).map((e) => JSON.stringify({ type: e.type, at: e.at, ...(e.jobId ? { jobId: e.jobId } : {}) })),
    '', `[your last reports] ${o.reports.length}:`,
    ...o.reports.map((r) => `- ${r.at}: ${r.report.replace(/\s+/g, ' ')}`),
    '',
    'This turn only looks: read what you need, change nothing. Then answer with a short report for your trail: what you saw',
    'against your goal, what you decided, and what a person should do now, if anything. When nothing needs doing, say so in one line.',
  ].join('\n');
}

/** The conductors, kept in the user's database (src/store/conductors.ts). */
export interface ConductorRepository {
  list(): Conductor[];
  get(id: string): Conductor | undefined;
  byName(name: string): Conductor | undefined;
  keep(c: Conductor): void;
  remove(id: string): void;
}
