// Conductors (issue #3177, design.md "Conductors"): an admin makes, changes and removes a standing conductor; a person wakes
// one that is on; anyone reads them and a conductor's trail (its events, newest first). The turns themselves are the
// conductor service's (src/conductors/runs.ts): this file never starts a job.
import { conductorProblem, type Conductor, type ConductorInput, type ConductorTrailEntry, type ConductorView } from '../domain/conductors.ts';
import { DEFAULT_MONITOR_EVERY_MINUTES } from '../domain/conductor-monitors.ts';
import { EVENT_TYPES, type EventType } from '../domain/event-types.ts';
import type { EngineContext } from './context.ts';
import { nowIso } from './context.ts';
import { EngineError } from './errors.ts';

/** Every event of a conductor's trail. */
export const CONDUCTOR_EVENTS: EventType[] = [
  'conductor.saved', 'conductor.removed', 'conductor.wake_asked', 'conductor.heartbeat', 'conductor.turn_started', 'conductor.turn_ended',
  'conductor.delegated', 'conductor.worker_ended', 'conductor.worker_overdue',
];
/** How many of the newest conductor events a trail read looks through. */
const TRAIL_SCAN = 1_000;

export interface ConductorCommands {
  conductorsView(): { conductors: Conductor[] };
  /** One conductor and its trail, newest first, at most `limit` (default 100). 404: no such conductor. */
  conductorView(id: string, limit?: number): ConductorView;
  /** Make a conductor (no `id`) or change one. 400: a setting out of range. 404: no such conductor. 409: another has its name. */
  saveConductor(input: ConductorInput, by: string, id?: string): Conductor;
  /** 404: no such conductor. */
  removeConductor(id: string, by: string): void;
  /** Its next check starts a turn. 404: no such conductor. 409: it is off. */
  wakeConductor(id: string, by: string): Conductor;
}

/** The trail of `conductorId` among `events`, newest first. */
export const trailOf = (events: readonly { type: string; at: string; jobId?: string; data: Record<string, unknown> }[], conductorId: string, limit: number): ConductorTrailEntry[] =>
  events.filter((e) => e.data.conductorId === conductorId).slice(0, limit).map((e) => ({ type: e.type, at: e.at, ...(e.jobId ? { jobId: e.jobId } : {}), data: e.data }));

export function createConductorCommands(c: EngineContext): ConductorCommands {
  const { store } = c;
  const found = (id: string): Conductor => {
    const k = store.conductors.get(id);
    if (!k) throw new EngineError('not_found', `conductor ${id} not found`);
    return k;
  };
  return {
    conductorsView: () => ({ conductors: store.conductors.list() }),

    conductorView: (id, limit = 100) => ({ conductor: found(id), trail: trailOf(store.events.recent(TRAIL_SCAN, CONDUCTOR_EVENTS), id, limit) }),

    saveConductor(input, by, id) {
      const problem = conductorProblem(input, EVENT_TYPES);
      if (problem) throw new EngineError('invalid', problem);
      return store.tx(() => {
        const was = id === undefined ? undefined : found(id);
        const other = store.conductors.byName(input.name);
        if (other && other.id !== id) throw new EngineError('conflict', `a conductor named ${input.name} exists already`);
        const now = nowIso(c);
        // A setting replaces the setting whole; where the conductor stands stays. Turned on now: a change before now wakes nothing.
        const { harness: _h, model: _m, maxWorkers: _x, workerRepos: _r, workerWaitHours: _w, wakeOnSignals: _s, wakeOnMonitors: _o, monitorEveryMinutes: _e, memory: _y, ...kept } = was ?? { createdBy: by, createdAt: now };
        const next: Conductor = { ...kept, ...input, id: was?.id ?? c.idGen(), updatedAt: now, ...(input.enabled && !was?.enabled ? { enabledAt: now } : {}) } as Conductor;
        store.conductors.keep(next);
        store.events.append({ type: 'conductor.saved', data: { by, conductorId: next.id, name: next.name, created: !was, enabled: next.enabled, heartbeatMinutes: next.heartbeatMinutes, wakeGapMinutes: next.wakeGapMinutes, wakeOn: next.wakeOn, wakeOnEvent: next.wakeOnEvent,
          ...(next.maxWorkers !== undefined ? { maxWorkers: next.maxWorkers } : {}), ...(next.workerRepos ? { workerRepos: next.workerRepos } : {}), ...(next.wakeOnSignals?.length ? { wakeOnSignals: next.wakeOnSignals } : {}),
          ...(next.wakeOnMonitors?.length ? { wakeOnMonitors: next.wakeOnMonitors, monitorEveryMinutes: next.monitorEveryMinutes ?? DEFAULT_MONITOR_EVERY_MINUTES } : {}), ...(next.memory === false ? { memory: false } : {}) } });
        return next;
      });
    },

    removeConductor(id, by) {
      store.tx(() => {
        const k = found(id);
        store.conductors.remove(id);
        store.events.append({ type: 'conductor.removed', data: { by, conductorId: id, name: k.name } });
      });
    },

    wakeConductor(id, by) {
      return store.tx(() => {
        const k = found(id);
        if (!k.enabled) throw new EngineError('conflict', `conductor ${k.name} is off: turn it on first`);
        const next: Conductor = { ...k, wakeAsked: { by, at: nowIso(c) } };
        store.conductors.keep(next);
        store.events.append({ type: 'conductor.wake_asked', data: { by, conductorId: id } });
        return next;
      });
    },
  };
}
