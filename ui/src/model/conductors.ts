// The conductors in the UI (issue #3177 part 2, design.md "Conductors: the UI"): the form as a person edits it and the
// setting it sends, where a conductor stands in one line, and each entry of its trail in plain words. Pure. The daemon checks
// the setting again (`conductorProblem`); the bounds here are its bounds (src/domain/conductors.ts), kept in step by hand
// because the UI imports only types of src/.
import type { Conductor, ConductorInput, ConductorTrailEntry, ConductorTrigger } from '../../../src/domain/conductors.ts';
import { ago } from './format.ts';

const HEARTBEAT = { min: 5, max: 10_080 };
const WAKE_GAP = { min: 1, max: 1_440 };
const MAX_WAKE_ON = 50;
const WORKERS = { min: 0, max: 5 };
const WORKER_WAIT = { min: 1, max: 168 };
const MAX_WORKER_REPOS = 20;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAX_WAKE_ON_SIGNALS = 20;
const SIGNAL_LINK_KINDS = ['repo', 'issue', 'pull-request', 'merge-request', 'service', 'thread', 'incident'];
const MAX_WAKE_ON_MONITORS = 20;
const MONITOR_EVERY = { min: 1, max: 1_440 };
const MONITOR = /^(?:(?:pr|issue)\s+[\w.-]+\/[\w.-]+#\d+|(?:branch|deployment)\s+[\w.-]+\/[\w.-]+@[\w./-]+)$/i;

/** A conductor as a person edits it: the numbers and the event types as text. */
export interface ConductorDraft {
  name: string; role: string; goal: string; enabled: boolean; heartbeatMinutes: string; wakeOn: string; wakeOnEvent: boolean;
  wakeGapMinutes: string; harness: string; model: string;
  /** Part 3: its delegated workers — how many at work at once, the repositories they may open a pull request on, the wait in hours. */
  maxWorkers: string; workerRepos: string; workerWaitHours: string;
  /** Part 4: the Signal links it watches, `kind:ref` or `kind:*`, as text. */
  wakeOnSignals: string;
  /** Part 5: the objects it watches, `pr owner/name#N` and the like, as text, and how often it reads them, in minutes. */
  wakeOnMonitors: string; monitorEveryMinutes: string;
  /** Part 6: it keeps its own memory store. */
  memory: boolean;
}

/** A new conductor: off until a person turns it on, with the usual heartbeat (60) and wake gap (5). */
export const NEW_CONDUCTOR: ConductorDraft = { name: '', role: '', goal: '', enabled: false, heartbeatMinutes: '60', wakeOn: '', wakeOnEvent: true, wakeGapMinutes: '5', harness: '', model: '', maxWorkers: '0', workerRepos: '', workerWaitHours: '24', wakeOnSignals: '', wakeOnMonitors: '', monitorEveryMinutes: '5', memory: true };

export const conductorDraftOf = (c: ConductorInput): ConductorDraft => ({
  name: c.name, role: c.role, goal: c.goal, enabled: c.enabled, heartbeatMinutes: String(c.heartbeatMinutes), wakeOn: c.wakeOn.join(', '),
  wakeOnEvent: c.wakeOnEvent, wakeGapMinutes: String(c.wakeGapMinutes), harness: c.harness ?? '', model: c.model ?? '',
  maxWorkers: String(c.maxWorkers ?? 0), workerRepos: (c.workerRepos ?? []).join(', '), workerWaitHours: String(c.workerWaitHours ?? 24),
  wakeOnSignals: (c.wakeOnSignals ?? []).join(', '), wakeOnMonitors: (c.wakeOnMonitors ?? []).join(', '), monitorEveryMinutes: String(c.monitorEveryMinutes ?? 5),
  memory: c.memory !== false,
});

const minutes = (text: string, b: { min: number; max: number }): number | undefined => {
  const t = text.trim();
  const n = Number(t);
  return /^\d+$/.test(t) && n >= b.min && n <= b.max ? n : undefined;
};

/** The setting a draft sends, or what is wrong with it. `known`: every event type. An empty harness or model is not set. */
export function conductorInputOf(d: ConductorDraft, known: readonly string[]): { ok: true; input: ConductorInput } | { ok: false; error: string } {
  const name = d.name.trim(), role = d.role.trim(), goal = d.goal.trim(), harness = d.harness.trim(), model = d.model.trim();
  if (!name) return { ok: false, error: 'A conductor needs a name.' };
  if (!role) return { ok: false, error: 'A conductor needs a role.' };
  if (!goal) return { ok: false, error: 'A conductor needs a goal.' };
  const heartbeatMinutes = minutes(d.heartbeatMinutes, HEARTBEAT);
  if (heartbeatMinutes === undefined) return { ok: false, error: `The heartbeat is a whole number of minutes from ${HEARTBEAT.min} to ${HEARTBEAT.max}.` };
  const wakeGapMinutes = minutes(d.wakeGapMinutes, WAKE_GAP);
  if (wakeGapMinutes === undefined) return { ok: false, error: `The wake gap is a whole number of minutes from ${WAKE_GAP.min} to ${WAKE_GAP.max}.` };
  const wakeOn = d.wakeOn.split(/[\s,]+/).filter((t) => t !== '');
  if (wakeOn.length > MAX_WAKE_ON) return { ok: false, error: `A conductor wakes on at most ${MAX_WAKE_ON} event types.` };
  const twice = wakeOn.find((t, i) => wakeOn.indexOf(t) !== i);
  if (twice) return { ok: false, error: `${twice} is named twice.` };
  // A conductor's own events never wake a conductor: two conductors would wake each other with no end.
  if (wakeOn.some((t) => t.startsWith('conductor.'))) return { ok: false, error: 'A conductor event wakes no conductor.' };
  const unknown = wakeOn.find((t) => !known.includes(t));
  if (unknown) return { ok: false, error: `${unknown} is no event type.` };
  const maxWorkers = minutes(d.maxWorkers, WORKERS);
  if (maxWorkers === undefined) return { ok: false, error: `Workers at work is a whole number from ${WORKERS.min} to ${WORKERS.max}.` };
  const workerWaitHours = minutes(d.workerWaitHours, WORKER_WAIT);
  if (workerWaitHours === undefined) return { ok: false, error: `The wait on a worker is a whole number of hours from ${WORKER_WAIT.min} to ${WORKER_WAIT.max}.` };
  const workerRepos = d.workerRepos.split(/[\s,]+/).filter((r) => r !== '');
  if (workerRepos.length > MAX_WORKER_REPOS) return { ok: false, error: `Workers may open pull requests on at most ${MAX_WORKER_REPOS} repositories.` };
  const repoTwice = workerRepos.find((r, i) => workerRepos.indexOf(r) !== i);
  if (repoTwice) return { ok: false, error: `${repoTwice} is named twice.` };
  const badRepo = workerRepos.find((r) => !REPO.test(r));
  if (badRepo) return { ok: false, error: `${badRepo} is no repository (owner/name).` };
  const wakeOnSignals = d.wakeOnSignals.split(/[\s,]+/).filter((l) => l !== '');
  const signalProblem = signalLinksProblem(wakeOnSignals);
  if (signalProblem) return { ok: false, error: signalProblem };
  // Part 5: an object to watch has a space in it, so only commas and new lines part them.
  const wakeOnMonitors = d.wakeOnMonitors.split(/[,\n]+/).map((m) => m.trim().replace(/\s+/g, ' ')).filter((m) => m !== '');
  const monitorProblem = monitorsProblem(wakeOnMonitors);
  if (monitorProblem) return { ok: false, error: monitorProblem };
  const monitorEveryMinutes = minutes(d.monitorEveryMinutes, MONITOR_EVERY);
  if (monitorEveryMinutes === undefined) return { ok: false, error: `It reads what it watches every ${MONITOR_EVERY.min} to ${MONITOR_EVERY.max} minutes, a whole number.` };
  return { ok: true, input: {
    name, role, goal, enabled: d.enabled, heartbeatMinutes, wakeOn, wakeOnEvent: d.wakeOnEvent, wakeGapMinutes, ...(harness ? { harness } : {}), ...(model ? { model } : {}),
    maxWorkers, workerRepos, workerWaitHours, wakeOnSignals, wakeOnMonitors, monitorEveryMinutes, memory: d.memory,
  } };
}

/** What is wrong with the Signal links a conductor watches (src/domain/conductor-signals.ts `signalWakeProblem`), or undefined. */
function signalLinksProblem(links: string[]): string | undefined {
  if (links.length > MAX_WAKE_ON_SIGNALS) return `A conductor watches at most ${MAX_WAKE_ON_SIGNALS} Signal links.`;
  if (links.includes('repo:*')) return 'repo:* watches every repository: name one repository.';
  const bad = links.find((l) => { const at = l.indexOf(':'); return at <= 0 || !SIGNAL_LINK_KINDS.includes(l.slice(0, at)) || !l.slice(at + 1).trim(); });
  if (bad) return `${bad} is no Signal link (kind:ref or kind:*).`;
  const norm = links.map((l) => l.toLowerCase());
  const twice = links.find((_, i) => norm.indexOf(norm[i]!) !== i);
  return twice ? `${twice} is named twice.` : undefined;
}

/** What is wrong with the objects a conductor watches (src/domain/conductor-monitors.ts `monitorWakeProblem`), or undefined. */
function monitorsProblem(watch: string[]): string | undefined {
  if (watch.length > MAX_WAKE_ON_MONITORS) return `A conductor watches at most ${MAX_WAKE_ON_MONITORS} pull requests, issues, branches and deployments.`;
  const bad = watch.find((m) => !MONITOR.test(m));
  if (bad) return `${bad} is nothing a conductor watches (pr owner/name#N, issue owner/name#N, branch owner/name@branch or deployment owner/name@environment).`;
  // The kind and the repository in lower case, as the daemon's key: `PR Octo/App#1` and `pr octo/app#1` are one.
  const norm = watch.map((m) => m.replace(/^[^#@]+/, (p) => p.toLowerCase()));
  const twice = watch.find((_, i) => norm.indexOf(norm[i]!) !== i);
  return twice ? `${twice} is named twice.` : undefined;
}

/** What started a turn, in words. A Record of every trigger, so one added in the daemon and not here fails the UI typecheck. */
export const TRIGGER_TEXT: Record<ConductorTrigger, string> = { event: 'a change', heartbeat: 'the heartbeat', person: 'a person\'s wake', workers: 'a worker', signal: 'a Signal', monitor: 'a change of what it watches' };

/** Where a conductor stands, in one line: off, a turn at work, or parked, and a person's wake not taken yet. */
export function conductorState(c: Conductor, now: number): string {
  if (!c.enabled) return 'off';
  const t = c.lastTurn;
  const woken = c.wakeAsked && (!t || c.wakeAsked.at > t.startedAt) ? ` · ${c.wakeAsked.by} woke it: a turn starts at the next check` : '';
  if (t && !t.endedAt) return `a turn is at work, on ${TRIGGER_TEXT[t.trigger]}, since ${ago(t.startedAt, now)}${woken}`;
  const turn = t ? `last turn ${ago(t.startedAt, now)}, on ${TRIGGER_TEXT[t.trigger]}` : 'no turn yet';
  const beat = c.lastHeartbeatAt ? ` · last quiet heartbeat ${ago(c.lastHeartbeatAt, now)}` : '';
  const atWork = (c.workers ?? []).filter((w) => !w.endedAt).length;
  const workers = atWork ? ` · waits on ${atWork} worker${atWork === 1 ? '' : 's'}` : '';
  const unread = Object.keys(c.monitorProblems ?? {}).length;
  const problems = unread ? ` · cannot read ${unread} of what it watches` : '';
  return `parked · ${turn}${beat}${workers}${problems}${woken}`;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const changes = (n: unknown): string => (typeof n === 'number' ? `, ${n} change${n === 1 ? '' : 's'}` : '');

/** One entry of a conductor's trail in plain words. */
export function trailText(e: ConductorTrailEntry): string {
  const d = e.data;
  switch (e.type) {
    case 'conductor.saved': return `${str(d.by)} ${d.created ? 'made' : 'changed'} it, ${d.enabled ? 'on' : 'off'}`;
    case 'conductor.removed': return `${str(d.by)} removed it`;
    case 'conductor.wake_asked': return `${str(d.by)} woke it`;
    case 'conductor.heartbeat': return 'quiet heartbeat: no change, no turn';
    case 'conductor.turn_started': {
      const on = TRIGGER_TEXT[d.trigger as ConductorTrigger] ?? str(d.trigger);
      return `turn started on ${on}${d.event ? ` (${str(d.event)})` : ''}${changes(d.changes)}`;
    }
    case 'conductor.turn_ended': {
      if (d.outcome === 'failed') return `turn failed: ${str(d.error) || 'no reason given'}`;
      const asked = typeof d.delegated === 'number' ? ` · asked for ${d.delegated} worker${d.delegated === 1 ? '' : 's'}` : '';
      const refused = Array.isArray(d.refused) && d.refused.length ? ` · refused ${d.refused.length} ask${d.refused.length === 1 ? '' : 's'}: ${d.refused.map(str).join('; ')}` : '';
      return `turn finished: ${str(d.report) || 'no report'}${asked}${refused}`;
    }
    case 'conductor.delegated': return `delegated a worker: ${str(d.title)}${d.repo ? ` (${str(d.repo)})` : ''}`;
    case 'conductor.worker_ended': return `worker ${str(d.outcome)}: ${str(d.title)}`;
    case 'conductor.worker_overdue': return `worker past its wait: ${str(d.title)}`;
    default: return e.type;
  }
}
