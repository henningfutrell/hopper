// A join in the waiting room (issue #3164, design.md "Signals: a person's join"): a job joins the work of another job, so
// related triggers are one work item, not disconnected jobs. The watcher's join act (part 2) and a person's join (part 5)
// both keep it as the job's `roomFlag { kind: join, into }`; the room holds the job `held` until a person releases it, a
// person unjoins it, or the watcher's act is undone. No chains: a job joins only a job that is not itself joined, and a job
// that others joined into joins nothing.
import type { Job, JobId } from '../domain/types.ts';
import type { EngineContext } from './context.ts';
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
