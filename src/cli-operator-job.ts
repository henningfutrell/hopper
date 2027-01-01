// The `hopper job` commands (issues #374, #724, #1460, #1780, #3403; design.md "Operator actions from the CLI", "Next
// actions of a held job"): list the jobs, show one — with what it waits on, the hold its trust stamp gives now, and for a
// held job each next action: the command that clears the hold and who may run it —, and act on one. Each job action
// takes the full id or the short id: the short id is resolved to the full id first, as the routes take the full id.
import { holdActions, isStampHold } from './domain/hold-actions.ts';
import type { StampView } from './domain/stamp-view.ts';
import { SHORT_ID_LENGTH } from './domain/job-id-start.ts';
import type { Job } from './domain/types.ts';
import { ownWaitOf } from './cli-operator-queue.ts';
import { parseArgs } from 'node:util';
import { usage, type Call, type Getter } from './cli-operator-call.ts';
import { directCall } from './cli-operator-direct.ts';
import { dismissCall } from './cli-operator-dismiss.ts';
import { transcriptArchiveCall } from './cli-operator-transcript-archive.ts';

export const JOB_LIST_USAGE = `  hopper job list [--status <status>[,<status>...]] [--limit <1-1000>]
                                                     the jobs, newest first, in any state (default 100): each its full id, short id,
                                                     state, title, why it is held or waits, and a held one's next actions (next)`;

/** A job in a list: its full id and short id, where it stands, and a held one's next actions. */
export function jobInList(job: Job): Record<string, unknown> {
  return {
    id: job.id, shortId: job.id.slice(0, SHORT_ID_LENGTH), status: job.status, title: job.source?.title ?? job.spec.goal,
    ...(job.source?.url ? { url: job.source.url } : {}),
    ...(job.holdReason ? { holdReason: job.holdReason } : {}), ...(job.waitReason ? { waitReason: job.waitReason } : {}),
    ...(job.status === 'held' ? { next: holdActions(job.id, job.holdReason) } : {}),
  };
}

/** `hopper job list`: `GET /api/jobs`, each job in short. */
export function jobListCall(args: string[]): Call {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { status: { type: 'string' }, limit: { type: 'string' } } });
  if (positionals.length > 0) throw usage('job list [--status <status>[,<status>...]] [--limit <1-1000>]');
  const q = new URLSearchParams({ ...(values.status ? { status: values.status } : {}), ...(values.limit ? { limit: values.limit } : {}) }).toString();
  return { role: 'viewer', path: `/api/jobs${q ? `?${q}` : ''}`, pick: (a) => (a as { jobs: Job[] }).jobs.map(jobInList) };
}

const FULL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The full id of the job `id` names, by its full id or its short id; the daemon's refusal says why none or more than one.
 * A full id is used as it is, with no read: a grant whose scopes hold the action but no read of jobs still acts with it.
 */
export async function fullJobId(id: string, get: Getter): Promise<string> {
  if (FULL_ID.test(id)) return id;
  return ((await get(`/api/jobs/${encodeURIComponent(id)}`)) as Job).id;
}

/** What `holdNow` says of a stamp hold its stamp no longer gives. */
export const STALE_STAMP_HOLD = 'its trust stamp no longer holds it: it goes on at the hopper\'s next decision step, with nothing to do by hand';

/**
 * The job as `job show` prints it. `trust`: its stamp's level and the hold it gives now (`startHold`), which the decider
 * puts in `holdReason` at its next step: when the two differ, `holdNow` says the hold that applies, and `next` follows it.
 * `next`: a held job's next actions; none when the hold that applied is gone.
 */
export async function jobShown(id: string, get: Getter): Promise<Record<string, unknown>> {
  const job = (await get(`/api/jobs/${encodeURIComponent(id)}`)) as Job;
  const stamp = (await get(`/api/jobs/${encodeURIComponent(job.id)}/stamp`)) as StampView;
  const held = job.status === 'held';
  // A stamp hold the stamp no longer gives (a quarantine lifted, a trust approved): the decider's next step lets it go on.
  const stale = held && !stamp.startHold && isStampHold(job.holdReason);
  const hold = held && !stale ? (stamp.startHold ?? job.holdReason) : undefined;
  return {
    ...job, ...ownWaitOf(job),
    trust: { level: stamp.level, startHold: stamp.startHold },
    ...(stale ? { holdNow: STALE_STAMP_HOLD } : hold && hold !== job.holdReason ? { holdNow: hold } : {}),
    ...(held ? { next: holdActions(job.id, hold) } : {}),
  };
}

/** The job commands' usage lines. */
export const JOB_USAGE = `  Every hopper job <verb> <id> takes the job's full id or its short id (its first 8 characters or more, as the views show it).
${JOB_LIST_USAGE}
  hopper job show <id>                               one job: its state, the issues it depends on (dependsOn), why it is held or waits (holdReason, waitReason), the hold its
                                                     trust stamp gives now (trust), and for a held job each next action: the command that
                                                     clears the hold and who may run it (next); or, on its own wait, what it waits on
  hopper job accept <id>                             let a waiting job through the queue gate: it joins the end of the user order
  hopper job reject <id> [--reason <text>]           a waiting job ends rejected, the reason kept on it
  hopper job cancel <id> [--reason <text>]           any job that has not ended ends cancelled, the reason kept on it
  hopper job park <id> [--reason <text>] [--until <condition>]  park a running job, or one on a question, a proposal or a research report: it leaves its lane, and keeps its work; --until owner/name#N, #N, job <id> or an ISO time: the hopper picks it up once that issue or pull request ends, that job ends, or that time passes
  hopper job pick-up <id> [--fresh-session]          pick a parked job up: it waits again where it was parked, or resumes its session;
                                                     --fresh-session confirms that a job with no agent session to resume starts a fresh one
  hopper job rerun <id>                              run a failed, finished, rejected or cancelled job again; it runs its item's approved text
  hopper job cleaned-up <id>                         an ended job whose cleanup cannot reach its machine: its pane is closed, or its machine is gone for good; its item's jobs may run
                                                     — or whose cleanup left failed entries: they are removed by hand, or gone with their machine
  hopper job end-wait <id> [--note <text>]           end a job's own wait: it goes on, told the note; a stranded one resumes its session
  hopper job release-wait <id>                       end the agent of a job on its own wait and keep its checkpoint: it no longer holds its machine
  hopper job rework <id> --notes <text>              send a done job's open pull request back: it becomes a draft, a new job reworks it, told the notes
  hopper job keep-original <id>                      a job held because its item changed: it runs the original text
  hopper job accept-new-text <id>                    a job held because its item changed: it runs the new text (the owner only, as Access decides)
  hopper job quarantine|unquarantine <id>            quarantine a job: held, and it reaches nothing through the hopper; or lift it
  hopper job approve-trust <id>                      approve the trust of a job Jev's check, a deny or an edit lowered, or one with no item
  hopper job gate-pass <id>                          let a job held at the blast-radius gate through (the hopper's admin)
  hopper job stamp <id>                              a job's trust stamp: its level, whether it verifies, and what it holds (start, gate 2, doors)`;

export function jobCall(args: string[]): Call {
  const direct = directCall(args[0], args.slice(1));
  if (direct) return direct;
  if (args[0] === 'dismiss') return dismissCall(args.slice(1));
  if (args[0] === 'transcript-archive') return transcriptArchiveCall(args.slice(1));
  if (args[0] === 'list') return jobListCall(args.slice(1));
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { reason: { type: 'string' }, notes: { type: 'string' }, note: { type: 'string' }, until: { type: 'string' }, 'fresh-session': { type: 'boolean' } } }), [verb, id, ...extra] = positionals;
  if (!id || extra.length > 0) throw usage('job show|stamp|accept|reject|cancel|park|pick-up|rerun|cleaned-up|rework|keep-original|accept-new-text|quarantine|unquarantine|approve-trust|gate-pass|end-wait|release-wait <id>');
  const notes = values.notes, note = values.note;
  if (values['fresh-session'] !== undefined && verb !== 'pick-up') throw usage('job pick-up <id> [--fresh-session]');
  // Issue #3403: a short id is resolved to the job's full id first, as `job show` reads it; the route takes the full id.
  const to = (route: string, role: Call['role'], body: (get: Getter) => Promise<unknown> = async () => ({})): Call => ({
    role, path: `/ui/api/jobs/:id/${route}`, post: async (get) => ({ path: `/ui/api/jobs/${encodeURIComponent(await fullJobId(id, get))}/${route}`, body: await body(get) }),
  });
  // End a job's own wait (issue #1779: a stranded one too), as the job's End wait button.
  if (verb === 'end-wait' && notes === undefined && values.reason === undefined) return to('end-wait', 'operator', async () => (note === undefined ? {} : { note }));
  if (verb === 'end-wait' || note !== undefined) throw usage('job end-wait <id> [--note <text>]');
  // The whole job as the job view reads it; a held job's `holdReason` says why it is held, and one on its own wait what it waits on (issue #1780).
  // Issue #3403: and the hold its trust stamp gives now, and each next action of a held job.
  if (verb === 'show' && notes === undefined && values.reason === undefined) return { role: 'viewer', path: `/api/jobs/${encodeURIComponent(id)}`, gather: (get) => jobShown(id, get) };
  // Its trust stamp (issue #655 part 10): whether it verifies, and what it holds or lets through.
  if (verb === 'stamp' && notes === undefined && values.reason === undefined) return { role: 'viewer', path: `/api/jobs/${encodeURIComponent(id)}/stamp` };
  if (verb === 'rework' && notes !== undefined && values.reason === undefined) return to('rework', 'operator', async () => ({ notes }));
  if (verb === 'rework' || notes !== undefined) throw usage('job rework <id> --notes <text>');
  if (verb === 'park') return to('park', 'operator', async () => ({ ...(values.reason === undefined ? {} : { reason: values.reason }), ...(values.until === undefined ? {} : { until: values.until }) })); if (values.until !== undefined) throw usage('job park <id> [--reason <text>] [--until <condition>]'); // a park condition (issue #2890)
  if (verb === 'reject' || verb === 'cancel') return to(verb, 'operator', async () => (values.reason === undefined ? {} : { reason: values.reason }));
  if (values.reason !== undefined) throw usage('job reject|cancel|park <id> --reason <text>');
  // Pick up (issue #2167), as the Parked view's: the re-queue route; --fresh-session is its confirmation (issue #530, #3577).
  if (verb === 'pick-up') return { ...to('requeue', 'operator', async () => (values['fresh-session'] ? { freshSession: true } : {})), refused: (m) => (m.includes('confirm with freshSession') ? `${m}\nrun hopper job pick-up ${id} --fresh-session to confirm it` : m) };
  // Run again, and the two ways on for a job held because its item changed (issue #662): each its own route.
  // Quarantine and its lift (issue #655) too.
  // Mark closed (issue #2427): an ended job's deferred cleanup is done, its pane closed or its machine gone for good.
  if (verb === 'cleaned-up') return to('cleaned-up', 'operator');
  if (verb === 'gate-pass') return to('gate-pass', 'admin');
  if (['rerun', 'release-wait', 'keep-original', 'accept-new-text', 'quarantine', 'unquarantine', 'approve-trust'].includes(verb ?? '')) return to(verb!, 'operator');
  if (verb === 'accept') {
    // As the Queue view's Accept: the accepted waiting jobs in queue order, then this one.
    return { role: 'operator', path: '/ui/api/queue/order', body: async (get) => {
      const full = await fullJobId(id, get);
      const { waiting } = await get('/api/queue') as { waiting: { id: string; accepted?: boolean }[] };
      return { jobIds: [...waiting.filter((j) => j.accepted !== false && j.id !== full).map((j) => j.id), full] };
    } };
  }
  throw usage('job show|stamp|accept|reject|cancel|park|pick-up|rerun|cleaned-up|rework|keep-original|accept-new-text|quarantine|unquarantine|approve-trust|gate-pass|end-wait|release-wait <id>');
}
