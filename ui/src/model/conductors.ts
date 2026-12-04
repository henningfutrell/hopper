// The conductors in the UI (issue #3177 part 2, design.md "Conductors: the UI"): the form as a person edits it and the
// setting it sends, where a conductor stands in one line, and each entry of its trail in plain words. Pure. The daemon checks
// the setting again (`conductorProblem`); the bounds here are its bounds (src/domain/conductors.ts), kept in step by hand
// because the UI imports only types of src/.
import type { Conductor, ConductorInput, ConductorTrailEntry, ConductorTrigger } from '../../../src/domain/conductors.ts';
import { ago } from './format.ts';

const HEARTBEAT = { min: 5, max: 10_080 };
const WAKE_GAP = { min: 1, max: 1_440 };
const MAX_WAKE_ON = 50;

/** A conductor as a person edits it: the numbers and the event types as text. */
export interface ConductorDraft {
  name: string; role: string; goal: string; enabled: boolean; heartbeatMinutes: string; wakeOn: string; wakeOnEvent: boolean;
  wakeGapMinutes: string; harness: string; model: string;
}

/** A new conductor: off until a person turns it on, with the usual heartbeat (60) and wake gap (5). */
export const NEW_CONDUCTOR: ConductorDraft = { name: '', role: '', goal: '', enabled: false, heartbeatMinutes: '60', wakeOn: '', wakeOnEvent: true, wakeGapMinutes: '5', harness: '', model: '' };

export const conductorDraftOf = (c: ConductorInput): ConductorDraft => ({
  name: c.name, role: c.role, goal: c.goal, enabled: c.enabled, heartbeatMinutes: String(c.heartbeatMinutes), wakeOn: c.wakeOn.join(', '),
  wakeOnEvent: c.wakeOnEvent, wakeGapMinutes: String(c.wakeGapMinutes), harness: c.harness ?? '', model: c.model ?? '',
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
  return { ok: true, input: { name, role, goal, enabled: d.enabled, heartbeatMinutes, wakeOn, wakeOnEvent: d.wakeOnEvent, wakeGapMinutes, ...(harness ? { harness } : {}), ...(model ? { model } : {}) } };
}

/** What started a turn, in words. A Record of every trigger, so one added in the daemon and not here fails the UI typecheck. */
export const TRIGGER_TEXT: Record<ConductorTrigger, string> = { event: 'a change', heartbeat: 'the heartbeat', person: 'a person\'s wake' };

/** Where a conductor stands, in one line: off, a turn at work, or parked, and a person's wake not taken yet. */
export function conductorState(c: Conductor, now: number): string {
  if (!c.enabled) return 'off';
  const t = c.lastTurn;
  const woken = c.wakeAsked && (!t || c.wakeAsked.at > t.startedAt) ? ` · ${c.wakeAsked.by} woke it: a turn starts at the next check` : '';
  if (t && !t.endedAt) return `a turn is at work, on ${TRIGGER_TEXT[t.trigger]}, since ${ago(t.startedAt, now)}${woken}`;
  const turn = t ? `last turn ${ago(t.startedAt, now)}, on ${TRIGGER_TEXT[t.trigger]}` : 'no turn yet';
  const beat = c.lastHeartbeatAt ? ` · last quiet heartbeat ${ago(c.lastHeartbeatAt, now)}` : '';
  return `parked · ${turn}${beat}${woken}`;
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
    case 'conductor.turn_ended': return d.outcome === 'failed' ? `turn failed: ${str(d.error) || 'no reason given'}` : `turn finished: ${str(d.report) || 'no report'}`;
    default: return e.type;
  }
}
