// A job agent's run recorded as a `job` agent-call record (issue #3319 part 3, src/domain/job-calls.ts): `begin` as the run
// claims the job, `end` as its end step records the outcome (or the run leaves its machine, or is parked). The dialogue is
// the agent session read as the run ended (`Checkpoints.tokens`, scrubbed for the transcript archive), else the job's
// checkpoint's — the only copy when its machine is lost. Never throws, and never holds the run: a record not kept is said.
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { jobRunBegin, jobRunDone, JOB_CALL_EVENTS_READ, JOB_CALL_SUBSYSTEM, type JobRunEnd } from '../domain/job-calls.ts';
import { parseTranscript, type TranscriptTurn } from '../domain/transcript.ts';
import type { Job } from '../domain/types.ts';
import { PROVIDER, type UsageEvent } from '../domain/usage-events.ts';
import type { EngineContext } from './context.ts';

const unpack = promisify(gunzip);
/** The usage events read in one page: the store's largest. */
const EVENT_PAGE = 500;
/** The most a session may unpack to for its record: the checkpoint cap, unpacked. */
const MAX_UNPACKED = 512 * 1024 * 1024;

type Ctx = Pick<EngineContext, 'store' | 'executors' | 'agentCalls'>;

/** The harness that runs the job's agent: its executor plugin's declared harness, else the executor's name. */
const harnessOf = (c: Ctx, job: Job): string => c.executors.get(job.spec.executor)?.harness?.harness ?? job.spec.executor;

/** A run of `job` starts: its `started` record. */
export function beginJobCall(c: Ctx, job: Job): void {
  if (!c.agentCalls) return;
  const harness = harnessOf(c, job);
  c.agentCalls.begin(jobRunBegin(job, harness, PROVIDER[harness]));
}

/** The turns of a session log, gzip; none when it cannot be read. */
async function turnsOf(session: Buffer | undefined): Promise<TranscriptTurn[]> {
  if (!session) return [];
  try {
    return parseTranscript((await unpack(session, { maxOutputLength: MAX_UNPACKED })).toString('utf8'));
  } catch {
    return [];
  }
}

/** The usage events of a run, oldest first, a page at a time; at most `JOB_CALL_EVENTS_READ`. */
function runEvents(c: Ctx, jobId: string, since: string | undefined): UsageEvent[] {
  const read: UsageEvent[] = [];
  let before: string | undefined;
  while (read.length < JOB_CALL_EVENTS_READ) {
    const page = c.store.usageEvents.list({ jobId, ...(since ? { since } : {}), ...(before ? { before } : {}), limit: EVENT_PAGE });
    read.push(...page);
    const last = page.at(-1);
    if (!last || page.length < EVENT_PAGE) break;
    before = `${last.at ?? last.readAt}|${last.id}`;
  }
  return read.reverse();
}

/**
 * The run of job `jobId` ended: its record completed. `session`: the session read as it ended, gzip and scrubbed; absent, the
 * job's checkpoint's. Does not wait: the record of this run is found now, and completed after.
 */
export function endJobCall(c: Ctx, jobId: string, end: JobRunEnd, session?: Buffer): void {
  const calls = c.agentCalls;
  if (!calls) return;
  try {
    const job = c.store.jobs.get(jobId);
    if (!job) return;
    const since = job.startedAt, events = runEvents(c, jobId, since), kept = session ?? c.store.checkpoints.get(jobId)?.session;
    // The open record is found now, as the run ends; the session is unpacked after, off the run's step.
    void calls.end({ jobId, subsystem: JOB_CALL_SUBSYSTEM }, turnsOf(kept).then((turns) => jobRunDone(job, end, turns, events, since)));
  } catch (e) {
    console.warn(`hopper: the record of job ${jobId}'s run was not completed: ${(e as Error).message}`);
  }
}
