// session_send (issue #3178 part 4, design.md "session_send: a message to another session"): a running job or a person
// sends a message to another job's session. In one tx: the user's setting, the target, the sender, the key and the
// generation are checked, and the message is queued on the target as a note (`job.session_message_added`), once per key
// and sender. Then, when the send asks and the user's setting lets it, a parked target is picked up, or the wait of one
// on its own wait ended: it gets the message as it resumes. A newer job of the target's item never gets it (notes.ts).
import { a2aRefusal, provenanceOf, type A2aProvenance } from '../domain/a2a-gateway.ts';
import { effectiveSecurityControls } from '../domain/security-controls.ts';
import { noteRefusal, supersededWhy, type Job, type JobNote, type SessionSendAsk, type SessionSender } from '../domain/types.ts';
import { nowIso, type EngineContext } from './context.ts';
import { EngineError } from './errors.ts';

/** What a send answers: the message, whether the key was seen before, the target's generation, and how the wake went. */
export interface SessionSent { message: JobNote; replayed: boolean; generation: number; woken?: boolean; notWoken?: string }

export interface SessionSendCommands {
  /** session_send: the message queued on `ask.to`, once per key and sender. Not found; conflict when off, to itself, superseded or ended. */
  sessionSend(ask: SessionSendAsk, sender: SessionSender): SessionSent;
}

/** The engine's acts a wake uses: the pick up of a parked job, and the end of a job's own wait. */
export interface WakeActs { requeue(id: string, who: { by: string; via: SessionSender['via'] | 'job' }): Job; endWait(id: string, note: string): Job }

type Recorded = { message: JobNote; replayed: boolean; job: Job } | { refused: string; event: { jobId: string; to: string; level: A2aLevel; targetLevel: A2aLevel } };
type A2aLevel = A2aProvenance['level'];

/** With the A2A gateway on for the target's work (issue #3176 part 18): the sender's provenance tag, or why it is refused. */
function gateway(c: EngineContext, job: Job, fromJob: string): { provenance: A2aProvenance } | Extract<Recorded, { refused: string }> {
  const sender = c.store.jobs.get(fromJob);
  const from = sender ? c.store.jobs.trustLevel(sender) : undefined;
  const to = c.store.jobs.trustLevel(job);
  const refused = a2aRefusal(from, to);
  if (!refused) return { provenance: provenanceOf(sender ?? { id: fromJob }, from) };
  return { refused: `the A2A gateway refuses the send to job ${job.id}: ${refused}`, event: { jobId: fromJob, to: job.id, level: from ?? 'none', targetLevel: to ?? 'none' } };
}

function record(c: EngineContext, ask: SessionSendAsk, sender: SessionSender): Recorded {
  const { store } = c;
  if (!store.settings.getWorkflows().sessionSend) throw new EngineError('conflict', 'session_send is off: an admin turns it on (POST /ui/api/workflows/settings, sessionSend)');
  const job = store.jobs.get(ask.to);
  if (!job) throw new EngineError('not_found', `job ${ask.to} not found`);
  if (sender.fromJob === job.id) throw new EngineError('conflict', 'a job sends no session message to itself');
  const seen = job.notes?.find((n) => n.key === ask.key && n.by === sender.by);
  if (seen) return { message: seen, replayed: true, job };
  const newest = job.source ? store.jobs.getBySourceKey(job.source.key)?.id : undefined;
  const superseded = supersededWhy(job, newest, ask.generation);
  if (superseded) throw new EngineError('conflict', `the send to job ${job.id} is superseded: ${superseded}`);
  const refused = noteRefusal(job.status, true);
  if (refused) throw new EngineError('conflict', `job ${job.id} takes no session message: ${refused}`);
  const at = { repo: job.source?.repo, machine: job.resumeOn ?? job.spec.machineId };
  const controls = effectiveSecurityControls(store.settings.getSecurityControls(), at);
  const untrusted = sender.fromJob !== undefined && controls.fencing.on;
  const gate = sender.fromJob !== undefined && controls.a2aGateway.on ? gateway(c, job, sender.fromJob) : undefined;
  if (gate && 'refused' in gate) return gate;
  const provenance = gate?.provenance;
  const message: JobNote = {
    id: c.idGen(), text: ask.text, by: sender.by, via: sender.via, at: nowIso(c), state: 'queued', key: ask.key,
    ...(sender.fromJob ? { fromJob: sender.fromJob } : {}), ...(ask.generation !== undefined ? { generation: ask.generation } : {}), ...(untrusted ? { untrusted: true as const } : {}),
    ...(provenance ? { provenance } : {}),
  };
  store.jobs.update(job.id, { notes: [...(job.notes ?? []), message] });
  store.events.append({
    type: 'job.session_message_added', jobId: job.id,
    data: { noteId: message.id, key: ask.key, person: sender.by, via: sender.via, ...(sender.fromJob ? { fromJob: sender.fromJob } : {}), ...(ask.generation !== undefined ? { generation: ask.generation } : {}), ...(untrusted ? { untrusted: true } : {}), ...(provenance ? { provenance } : {}), wake: ask.wake === true },
  });
  return { message, replayed: false, job };
}

/** The wake a send asked for, when the setting lets it: the target picked up, or its wait ended; else why not. */
function wake(c: EngineContext, job: Job, sender: SessionSender, acts: WakeActs): Pick<SessionSent, 'woken' | 'notWoken'> {
  if (!c.store.settings.getWorkflows().sessionWake) return { woken: false, notWoken: 'waking is off: the target gets the message when it goes on (an admin turns waking on: sessionWake)' };
  try {
    if (job.status === 'parked') acts.requeue(job.id, { by: sender.by, via: sender.fromJob ? 'job' : sender.via });
    else if (job.status === 'waiting_on') acts.endWait(job.id, `a session message came from ${sender.by}: read it, then go on`);
    else return { woken: false, notWoken: `job ${job.id} is ${job.status}: it gets the message when it goes on` };
    return { woken: true };
  } catch (e) {
    if (e instanceof EngineError) return { woken: false, notWoken: e.message };
    throw e;
  }
}

export function createSessionSendCommands(c: EngineContext, acts: WakeActs): SessionSendCommands {
  return {
    sessionSend(ask, sender) {
      const sent = c.store.tx(() => record(c, ask, sender));
      if ('refused' in sent) {
        const { jobId, ...data } = sent.event;
        c.store.events.append({ type: 'job.a2a_refused', jobId, data: { ...data, act: 'session_send' } });
        throw new EngineError('conflict', sent.refused);
      }
      const out: SessionSent = { message: sent.message, replayed: sent.replayed, generation: sent.job.attempts };
      return ask.wake && !sent.replayed ? { ...out, ...wake(c, sent.job, sender, acts) } : out;
    },
  };
}
