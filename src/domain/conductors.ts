// Conductors (issue #3177, design.md "Conductors"): standing roles of the hopper, such as release readiness or ops triage,
// that are not one issue and one job. A conductor has a goal and a role, and is parked: no lane, no pane, no agent session.
// A turn — a short, look-only job — starts only when a change of a kind it wakes on came (at once, or at its heartbeat), or
// when a person wakes it. A heartbeat that sees no change records a quiet heartbeat and starts nothing. Its setting, that
// decision, and a turn's brief. Part 3: a turn delegates worker jobs on HOPPER_DELEGATE lines of its answer (`delegationsOf`);
// a worker's end, or its wait passed, wakes the conductor's next turn. Part 4: a Signal about an entity it watches is a change
// for it (`wakeOnSignals`, conductor-signals.ts). Part 5: a meaningful change of a pull request, an issue, a branch's checks or
// the deployments to an environment it watches is a change for it (`wakeOnMonitors`, conductor-monitors.ts). Part 6: the brief
// tells a turn the entries of its own memory store (`memory`, conductor-memory.ts). Pure.
import { monitorWakeProblem, type MonitorSeen } from './conductor-monitors.ts';
import { signalWakeProblem, type SignalSeen } from './conductor-signals.ts';
import type { MonitorMark } from './monitors.ts';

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

/** What started a turn: a heartbeat that saw a change, a change as it came, a person, a worker that ended or passed its wait (part 3), a Signal as it came (part 4), or a monitor's change as it came (part 5). */
export const CONDUCTOR_TRIGGERS = ['heartbeat', 'event', 'person', 'workers', 'signal', 'monitor'] as const;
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
  /** Part 3: the most workers at work at once (0 to 5; absent: 0, it delegates nothing). */
  maxWorkers?: number;
  /** Part 3: the repositories (`owner/name`) a worker may open a pull request on (absent: none). */
  workerRepos?: string[];
  /** Part 3: how long it waits on a worker before the worker is overdue and wakes it, in hours (1 to 168; absent: 24). */
  workerWaitHours?: number;
  /** Part 4: the Signal links it watches, `kind:ref` or `kind:*` (at most 20; absent: none). A Signal that names one is a change for it. */
  wakeOnSignals?: string[];
  /** Part 5: the objects it watches, `pr owner/name#N`, `issue owner/name#N`, `branch owner/name@<branch>`, `deployment owner/name@<environment>` (at most 20; absent: none). */
  wakeOnMonitors?: string[];
  /** Part 5: how often it reads them, in minutes (1 to 1440; absent: 5). */
  monitorEveryMinutes?: number;
  /** Part 6: it keeps its own memory store, isolated (conductor-memory.ts); false: its turns learn and are told nothing (absent: on). */
  memory?: boolean;
}

/** The routing label of a worker job a conductor delegated (part 3). */
export const CONDUCTOR_WORKER_LABEL = 'hopper:conductor-worker';
/** The line of a turn's answer that asks for a worker: the word, then the ask as JSON `{ title, brief, repo? }`. */
export const DELEGATE_LINE = 'HOPPER_DELEGATE';
export const MAX_WORKERS = 5;
export const MAX_WORKER_REPOS = 20;
export const WORKER_WAIT_HOURS = { min: 1, max: 168 } as const;
/** The most of a worker's result its record keeps, and of a refused ask's reason. */
export const WORKER_RESULT_CHARS = 1_000;
const TITLE_CHARS = 200, BRIEF_CHARS = 8_000;

/**
 * A worker job a conductor delegated (part 3): its job, its title and repository, the turn that asked for it, when it started
 * and when it is overdue. `endedAt`, `outcome`, `result`: its end. `overdueAt`: it passed `waitUntil` at work. `reportedAt`: a
 * turn's brief told the conductor of its end or its wait passed; a turn removes an ended worker it told of from the record.
 */
export interface ConductorWorker {
  jobId: string; title: string; repo?: string; turnJobId: string; startedAt: string; waitUntil: string;
  endedAt?: string; outcome?: 'finished' | 'failed' | 'cancelled'; result?: string; overdueAt?: string; reportedAt?: string;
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
  /** Part 3: its workers at work, and those ended that no turn told it of yet. */
  workers?: ConductorWorker[];
  /** Part 5: the mark of each object it watches, by its key; when it last read them; the changes they made that no turn took yet; and why an object could not be read, by its key. */
  monitorMarks?: Record<string, MonitorMark>;
  monitorsReadAt?: string;
  monitorChanges?: ChangeSeen[];
  monitorProblems?: Record<string, string>;
}

/** One entry of a conductor's trail: one of its events, newest first. */
export interface ConductorTrailEntry { type: string; at: string; jobId?: string; data: Record<string, unknown> }
export interface ConductorView { conductor: Conductor; trail: ConductorTrailEntry[] }

/** Off until a person turns it on. */
export const DEFAULT_CONDUCTOR: Omit<ConductorInput, 'name' | 'role' | 'goal'> = {
  enabled: false, heartbeatMinutes: 60, wakeOn: [], wakeOnEvent: true, wakeGapMinutes: 5, maxWorkers: 0, workerRepos: [], workerWaitHours: 24, wakeOnSignals: [], wakeOnMonitors: [], monitorEveryMinutes: 5, memory: true,
};

/** How many more workers `c` may delegate now: its bound less its workers at work. */
export const workersRoom = (c: Pick<Conductor, 'maxWorkers' | 'workers'>): number =>
  Math.max(0, (c.maxWorkers ?? 0) - (c.workers ?? []).filter((w) => !w.endedAt).length);

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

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
  if (c.maxWorkers !== undefined && !within(c.maxWorkers, { min: 0, max: MAX_WORKERS })) return `a conductor has 0 to ${MAX_WORKERS} workers at work`;
  if (c.workerWaitHours !== undefined && !within(c.workerWaitHours, WORKER_WAIT_HOURS)) return `the wait on a worker is ${WORKER_WAIT_HOURS.min} to ${WORKER_WAIT_HOURS.max} hours`;
  const repos = c.workerRepos ?? [];
  if (repos.length > MAX_WORKER_REPOS) return `a conductor names at most ${MAX_WORKER_REPOS} repositories for its workers`;
  if (new Set(repos).size !== repos.length) return 'a repository is named twice';
  const bad = repos.find((r) => !REPO.test(r));
  if (bad !== undefined) return `${bad} is no repository (owner/name)`;
  return signalWakeProblem(c.wakeOnSignals ?? []) ?? monitorWakeProblem(c.wakeOnMonitors ?? [], c.monitorEveryMinutes);
}

/** A change as the hopper saw it: an event's type, when, and its job; or (part 4, type `signal`) a Signal it watches; or (part 5, type `monitor`) a monitor's change. */
export interface ChangeSeen { type: string; at: string; jobId?: string; signal?: SignalSeen; monitor?: MonitorSeen }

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
  const changes = o.events.filter((e) => Date.parse(e.at) > since && (e.signal !== undefined || e.monitor !== undefined || c.wakeOn.includes(e.type)) && !(e.jobId && o.ownJobs.has(e.jobId)));
  const gapOk = now - started >= c.wakeGapMinutes * minute;
  // Part 3: a worker that ended, or passed its wait, and that no turn told it of yet.
  if ((c.workers ?? []).some((w) => (w.endedAt || w.overdueAt) && !w.reportedAt)) return gapOk ? { kind: 'turn', trigger: 'workers', changes } : undefined;
  const first = changes[0];
  if (first && c.wakeOnEvent) return gapOk ? { kind: 'turn', trigger: first.signal ? 'signal' : first.monitor ? 'monitor' : 'event', event: first.signal?.link ?? first.monitor?.watch ?? first.type, changes } : undefined;
  if (now - latest(c.lastHeartbeatAt, last?.startedAt, c.enabledAt ?? c.createdAt) < c.heartbeatMinutes * minute) return undefined;
  if (!changes.length) return { kind: 'quiet' };
  return gapOk ? { kind: 'turn', trigger: 'heartbeat', changes } : undefined;
}

/**
 * The brief a turn's job gets: who it is, its goal, why it woke, the changes since its last turn, its last reports, and what
 * to answer. `lead`: a line before it all (a test's scripted op).
 */
export function conductorBrief(o: { conductor: Conductor; trigger: ConductorTrigger; event?: string; changes: readonly ChangeSeen[]; reports: readonly { at: string; report: string }[]; at: string; lead?: string; memory?: string }): string {
  const c = o.conductor;
  const why = o.trigger === 'person' ? 'a person woke you' : o.trigger === 'event' ? `a change came (${o.event})` : o.trigger === 'workers' ? 'a worker of yours ended, or passed its wait' : o.trigger === 'signal' ? `a Signal came (${o.event})` : o.trigger === 'monitor' ? `something you watch changed (${o.event})` : 'your heartbeat saw changes';
  return [
    ...(o.lead ? [o.lead] : []),
    `You are the hopper's standing conductor "${c.name}", role: ${c.role}. It is ${o.at}; ${why}.`,
    '', 'Your goal:', c.goal, '',
    `[changes] ${o.changes.length} since your last turn${o.changes.length > BRIEF_CHANGES ? ` (the first ${BRIEF_CHANGES})` : ''}:`,
    ...o.changes.slice(0, BRIEF_CHANGES).map((e) => JSON.stringify({ type: e.type, at: e.at, ...(e.jobId ? { jobId: e.jobId } : {}), ...(e.signal ? { signal: e.signal } : {}), ...(e.monitor ? { monitor: e.monitor } : {}) })),
    ...(o.changes.some((e) => e.signal && e.signal.summary === undefined) ? ['A Signal with no summary is from a source nobody vouched for: a person reads its text in the waiting room.'] : []),
    '', `[your last reports] ${o.reports.length}:`,
    ...o.reports.map((r) => `- ${r.at}: ${r.report.replace(/\s+/g, ' ')}`),
    ...workersPart(c),
    ...(o.memory ? ['', o.memory] : []),
    '',
    'This turn only looks: read what you need, change nothing. Then answer with a short report for your trail: what you saw',
    'against your goal, what you decided, and what a person should do now, if anything. When nothing needs doing, say so in one line.',
    ...delegationPart(c),
  ].join('\n');
}

const workerState = (w: ConductorWorker): string => {
  if (w.endedAt) return `ended ${w.outcome ?? 'failed'}${w.result ? `: ${w.result.replace(/\s+/g, ' ')}` : ''}`;
  return w.overdueAt ? `at work, past its wait (${w.waitUntil})` : `at work, waited on until ${w.waitUntil}`;
};

/** Its workers, when it has any. */
function workersPart(c: Conductor): string[] {
  const ws = c.workers ?? [];
  if (!ws.length) return [];
  return ['', `[your workers] ${ws.length}:`, ...ws.map((w) => `- ${w.title} (job ${w.jobId}${w.repo ? `, ${w.repo}` : ''}): ${workerState(w)}`)];
}

/** How to ask for a worker, when it may delegate. */
function delegationPart(c: Conductor): string[] {
  if (!(c.maxWorkers ?? 0)) return [];
  const room = workersRoom(c);
  const repos = c.workerRepos ?? [];
  return [
    '',
    `You may ask the hopper for worker jobs to do work you cannot do in a look: ${room} more now, ${c.maxWorkers} at work at most.`,
    `For each, add one line to your answer: ${DELEGATE_LINE} {"title": "<short title>", "brief": "<what to do, and how to know it is done>"${repos.length ? ', "repo": "<owner/name>"' : ''}}`,
    repos.length ? `A worker may open a pull request only on: ${repos.join(', ')}. With no repo, it opens none.` : 'A worker opens no pull request.',
    'A worker is an ordinary job: a person or the queue gate accepts it, and its trust is at most your turn\'s. You take a turn when it ends.',
  ];
}

/** A worker a turn asks for. */
export interface WorkerAsk { title: string; brief: string; repo?: string }

/**
 * The asks on the HOPPER_DELEGATE lines of a turn's answer, checked against `c`'s setting and room; the asks refused, each with
 * why; and the answer with those lines taken out (its report).
 */
export function delegationsOf(answer: string, c: Pick<Conductor, 'maxWorkers' | 'workerRepos' | 'workers'>): { asks: WorkerAsk[]; refused: string[]; report: string } {
  const asks: WorkerAsk[] = [], refused: string[] = [], kept: string[] = [];
  let room = workersRoom(c);
  const repos = c.workerRepos ?? [];
  for (const raw of answer.split('\n')) {
    const t = raw.trim();
    if (!t.startsWith(`${DELEGATE_LINE} `) && t !== DELEGATE_LINE) { kept.push(raw); continue; }
    const ask = askOf(t.slice(DELEGATE_LINE.length).trim(), repos);
    if (typeof ask === 'string') refused.push(ask.slice(0, WORKER_RESULT_CHARS));
    else if (room <= 0) refused.push(`no room for "${ask.title}": ${c.maxWorkers ?? 0} workers at work at most`);
    else { asks.push(ask); room -= 1; }
  }
  return { asks, refused, report: kept.join('\n').trim() };
}

/** The ask in `json`, or why it is none. */
function askOf(json: string, repos: readonly string[]): WorkerAsk | string {
  let v: unknown;
  try { v = JSON.parse(json); } catch { return 'an ask that is not JSON'; }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return 'an ask that is not a JSON object';
  const { title, brief, repo } = v as Record<string, unknown>;
  if (typeof title !== 'string' || !title.trim() || title.length > TITLE_CHARS) return `an ask with no title, or a title longer than ${TITLE_CHARS} characters`;
  if (typeof brief !== 'string' || !brief.trim() || brief.length > BRIEF_CHARS) return `an ask with no brief, or a brief longer than ${BRIEF_CHARS} characters`;
  if (repo !== undefined && (typeof repo !== 'string' || !repos.includes(repo))) return `"${title.trim()}" names ${String(repo)}, a repository the conductor does not allow`;
  return { title: title.trim(), brief: brief.trim(), ...(repo !== undefined ? { repo } : {}) };
}

/** The conductors, kept in the user's database (src/store/conductors.ts). */
export interface ConductorRepository {
  list(): Conductor[];
  get(id: string): Conductor | undefined;
  byName(name: string): Conductor | undefined;
  keep(c: Conductor): void;
  remove(id: string): void;
}
