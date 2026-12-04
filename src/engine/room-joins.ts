// A join in the waiting room (issue #3164, design.md "Signals: a person's join"): a job joins the work of another job, so
// related triggers are one work item, not disconnected jobs. The watcher's join act (part 2) and a person's join (part 5)
// both keep it as the job's `roomFlag { kind: join, into }`; the room holds the job `held` until a person releases it, a
// person unjoins it, the watcher's act is undone, or the job it joined ends (part 6: the join-end pass). No chains: a job joins only a job that is not itself joined, and a job
// that others joined into joins nothing.
import type { Job, JobId } from '../domain/types.ts';
import { nowIso, type EngineContext } from './context.ts';
import { EngineError } from './errors.ts';
import { isWaiting, unacceptedJobs } from './queue-gate.ts';

/** The states of a job at work: a job may join one of them, or one in the room. */
export const AT_WORK: readonly Job['status'][] = ['claimed', 'running', 'waiting_answer', 'waiting_on', 'operator_led'];
export const inRoom = (j: Job | undefined): j is Job => j !== undefined && isWaiting(j) && j.accepted === false;

/** Why `job` cannot join the job `into` now, or undefined: it can. */
export function joinBlocked(c: EngineContext, job: Job, into: Job | undefined): string | undefined {
  if (!into || (!AT_WORK.includes(into.status) && !inRoom(into))) return 'the job it joins is not in the waiting room or at work';
  if (into.roomFlag?.kind === 'join') return `job ${into.id} is joined into another job`;
  if (unacceptedJobs(c).some((j) => j.roomFlag?.kind === 'join' && j.roomFlag.into === job.id)) return `job ${job.id} cannot join: other jobs are joined into it`;
  return undefined;
}

export interface RoomJoinCommands {
  /** A person joins these jobs in the room into the job `into`. 404: a job is unknown; 409: one cannot join; then none does. */
  joinInRoom(jobIds: readonly string[], into: JobId, reason: string, by: string): Job[];
  /** A person ends the join of these jobs: each waits in the room again as it did. 409: one is not joined; then none is. */
  unjoinInRoom(jobIds: readonly string[], by: string): Job[];
}

const known = (c: EngineContext, id: string): Job => {
  const job = c.store.jobs.get(id);
  if (!job) throw new EngineError('not_found', `job ${id} not found`);
  return job;
};

export function createRoomJoinCommands(c: EngineContext): RoomJoinCommands {
  const { store } = c;
  return {
    joinInRoom(jobIds, intoId, reason, by) {
      return store.tx(() => {
        const into = known(c, intoId);
        const jobs = jobIds.map((id) => known(c, id));
        for (const job of jobs) {
          if (!isWaiting(job) || job.accepted !== false) throw new EngineError('conflict', `job ${job.id} is not in the waiting room`);
          const why = joinBlocked(c, job, into);
          if (why) throw new EngineError('conflict', why);
        }
        return jobs.map((job) => {
          const next = store.jobs.update(job.id, { roomFlag: { kind: 'join', into: into.id, by, reason } });
          store.events.append({ type: 'job.room_joined', jobId: job.id, data: { by, into: into.id, ...(reason ? { reason } : {}) } });
          return next;
        });
      });
    },

    unjoinInRoom(jobIds, by) {
      return store.tx(() => {
        const jobs = jobIds.map((id) => known(c, id));
        for (const job of jobs) if (!inRoom(job) || job.roomFlag?.kind !== 'join') throw new EngineError('conflict', `job ${job.id} is not joined into another job in the waiting room`);
        return jobs.map((job) => {
          const next = store.jobs.update(job.id, { roomFlag: undefined, roomReason: undefined });
          store.events.append({ type: 'job.room_unjoined', jobId: job.id, data: { by, into: job.roomFlag!.into! } });
          return next;
        });
      });
    },
  };
}

/** The ends of a job that holds joined work: `finished` takes them along, any other unjoins them. */
const ENDS: readonly Job['status'][] = ['finished', 'failed', 'cancelled', 'rejected'];

/**
 * The join-end pass (issue #3164 part 6), at most once each `everyMs`: each job in the room joined into a job that ended,
 * or is gone, ends its join. The job it joined finished: it is done with that work, and ends `finished`, so its source is
 * told as for any finished job. It failed, was cancelled, was rejected or is gone: the job is unjoined, and waits in the
 * room again as anything else holds it. Each is recorded as `job.room_join_ended`.
 */
export function createJoinEnds(c: EngineContext, everyMs: number): { run(): void } {
  let lastMs = -Infinity;
  return {
    run() {
      const now = c.clock.now().getTime();
      if (now - lastMs < everyMs) return;
      lastMs = now;
      try {
        const joined = unacceptedJobs(c).filter((j) => j.roomFlag?.kind === 'join' && j.roomFlag.into);
        if (!joined.length) return;
        const ended = c.store.tx(() => joined.filter((j) => endJoin(c, j.id)).length);
        if (ended) c.trigger('job.room_join_ended');
      } catch (e) {
        console.error('hopper: the join-end pass failed, it runs again later', e);
      }
    },
  };
}

/** End the join of `jobId` when the job it joined ended; true when it did. In the caller's transaction. */
function endJoin(c: EngineContext, jobId: JobId): boolean {
  const { store } = c;
  const job = store.jobs.get(jobId);
  if (!inRoom(job) || job.roomFlag?.kind !== 'join' || !job.roomFlag.into) return false;
  const intoId = job.roomFlag.into;
  const into = store.jobs.get(intoId);
  if (into && !ENDS.includes(into.status)) return false;
  const status = into?.status ?? 'gone';
  if (status === 'finished') {
    const result = `done with job ${intoId}, which it was joined into`;
    store.jobs.update(job.id, { status: 'finished', result, finishedAt: nowIso(c), roomFlag: undefined, roomReason: undefined });
    store.events.append({ type: 'job.room_join_ended', jobId: job.id, data: { into: intoId, status, outcome: 'finished' } });
    store.events.append({ type: 'job.finished', jobId: job.id, data: { result } });
  } else {
    store.jobs.update(job.id, { roomFlag: undefined, roomReason: undefined });
    store.events.append({ type: 'job.room_join_ended', jobId: job.id, data: { into: intoId, status, outcome: 'unjoined' } });
  }
  return true;
}
