// Needs a person (issue #516, design.md "Needs a person"): a failed job automatic handling has ended for is handed off
// to a person, and the hand-off stays open until a person acts — never dropped by age, a restart, or the recent
// failures' window. It opens when the assessor's record waits on a person (`handoffReason`), when a run again the
// assessor decided is refused, or when a failed job's locked entry is dismissed with nothing else to end it. It
// closes when its item runs again — from here, the Queue, the failure's Retry or the source; its record then turns
// `superseded` unless a run again is recorded on it (issue #517) —, when a person resolves it (issue #551), or when
// its job ends finished. Each is an event. A person's resolution says what they did, with a note: Continue (its job's
// own agent session resumes in its work tree, told the failure and the note; a new job of its item, told the same,
// when it cannot), I fixed it (its item runs again, told the note), Done by hand (its job ends finished, with a link)
// or Won't do (its locked entry dismissed: no more work). It is kept on the hand-off with who and when, and its job's
// source is told (the sync loop, `handoff.closed` with `resolution`). Stale data clears itself (issue
// #529): the sweep, and the start, close an open hand-off nothing waits on any more — a newer job of its item that no
// `job.queued` closed it for (a store from the build before), its job finished or gone, its item closed at its source.
// What its job's work shows at its source (issue #621, the work check) is kept on it for its card; work that shipped —
// a pull request of the job's merged, its item closed as completed — closes it and finishes its job. Its item's pull request
// merged as the whole item, or closed without a merge, ends it at once, from the ledger (issue #1461): no person dismisses it.
import type { Clock, RerunBy, RerunResult, UserStore } from '../domain/ports.ts';
import {
  jobPriorityTag, type ActingPerson, type DomainEvent, type FailureOutcome, type FailureRecord, type FailureSettings, type Handoff, type HandoffEnd, type HandoffReason,
  type ContinuedBy, type HandoffResolution, type HandoffResolutionAction, type HandoffView, type Job, type WorkState, workShipped,
} from '../domain/types.ts';
import type { DismissedBy } from '../domain/locked.ts';
import { ENDS_STALE } from './stale.ts';
import { live, LIVE_AGAIN_NOTE } from './continued.ts';
import { handoffCard } from './card.ts';
import { handoffBrief } from './brief.ts';
import { handoffReason, RAN_AGAIN, SETTLED } from './handoff.ts';
import { handoffView, newerOf, newestOfItem, resolvableOf, type TakesBack } from './view.ts';
import { newestOfJobs, passReads, staleEnd, staleOf } from './pass-reads.ts';

export type HandoffAction<T> = { ok: true; value: T } | { ok: false; reason: 'not_found' | 'conflict'; message: string };

/** What a person sends to resolve a hand-off (issue #551). */
export interface HandoffResolve { action: HandoffResolutionAction; note?: string; link?: string }

export interface HandoffsOptions {
  store: UserStore;
  clock: Clock;
  settings(): FailureSettings;
  /** Run an ended job's item again: the sync loop's Run again; `brief` what the new job is told after its prompt. */
  rerun(jobId: string, by: RerunBy, brief?: string, acting?: ActingPerson): Promise<RerunResult>;
  /** Continue a failed job in its own agent session (issue #551): the sync loop's. */
  continueJob(jobId: string, brief: string, by: ContinuedBy): Promise<RerunResult>;
  /** Whether the job's own agent session can resume: its executor parks, and it recorded one. */
  resumable(job: Job): boolean;
  /** Whether the job's source takes its item back now (issue #1010): the sync loop's. */
  takesBack: TakesBack;
  /** Finish a failed job whose work shipped (issue #621), its end told to its source again. false: it is no longer failed. */
  finishShipped(jobId: string, result: { summary: string; link?: string; backfill?: string }): boolean;
  /** Dismiss a failed job's locked entry (issue #355): Won't do leaves the queue too; `by` as `job.dismissed` says. Throws when it is not one. */
  dismiss(jobId: string, by?: DismissedBy): void;
  logger: { warn(line: string): void };
  /** False once the assessor stopped: a deferred follow-up does nothing. */
  live(): boolean;
}

export interface Handoffs {
  /** In a transaction: hand the record's job off if automatic handling has ended for it. */
  afterRecord(record: FailureRecord): void;
  /** The records a restart (or the build before) left waiting on a person with no hand-off: handed off now. */
  catchUp(): void;
  /**
   * A failure nothing ran again, whose item ran again since by any way (issue #517): its record `superseded`. Its
   * hand-off closed already, on the new job's `job.queued`.
   */
  supersede(): void;
  /**
   * The open hand-offs nothing waits on any more (issue #529), closed: a newer job of its item (`superseded`), its
   * job finished (`finished`), gone (`job_gone`) or live again (`resumed`, issue #1777). A store from the build before included.
   */
  settle(): void;
  /**
   * What the open hand-off's work showed at its source (issue #621), kept on it, with `handoff.checked` when it changed.
   * The work shipped: it closes (`finished`) and its job ends finished. Its item closed any other way, or gone (issue
   * #529): it closes (`item_closed`), its record `item_closed`.
   */
  checked(id: string, work: WorkState): void;
  /**
   * The failed jobs nothing waits on any more (issue #1123), dismissed by themselves: a newer job of its item took its
   * place (`superseded`), or its item is closed at its source, done or dropped (`item_closed`). An open hand-off of one
   * closes the same way, its record settled. Not one a person is resolving now. The ids dismissed.
   */
  dismissStale(): string[];
  /** Follow the job events that open or close a hand-off; a new job, or an item closed, dismisses what it left stale. */
  onEvent(e: DomainEvent): void;
  /** A person resolves an open hand-off (issue #551), `by` the person the UI session signed in, and the way (issue #623). */
  resolve(id: string, input: HandoffResolve, by: ActingPerson): Promise<HandoffAction<{ handoff: HandoffView; job?: Job }>>;
  /** Whether a person may resolve the hand-off so now (issue #1194: checked before the answer): its job, or why not. */
  resolvable(id: string, action: HandoffResolve['action']): HandoffAction<{ jobId: string }>;
  /** The hand-off as the Failures view shows it. */
  view(h: Handoff): HandoffView;
  prune(before: string): void;
}

const CATCH_UP = 1000;

/** Who resolved it, as the events name them (issue #623); none for a resolution made before. */
const actingOf = (r: HandoffResolution | undefined): ActingPerson | undefined => (r?.via ? { person: r.by, via: r.via } : undefined);
/** The outcomes a newer job of the item supersedes (issue #517): nothing ran it again yet. */
const SUPERSEDABLE: FailureOutcome[] = ['surfaced', 'not_retried', 'held'];

export function createHandoffs(o: HandoffsOptions): Handoffs {
  const { store } = o;
  const nowIso = () => o.clock.now().toISOString();

  function open(jobId: string, reason: HandoffReason, record: FailureRecord | undefined): void {
    const current = store.handoffs.forJob(jobId);
    if (current?.status === 'open') {
      if (record && !record.handoffId) store.failures.update(record.id, { handoffId: current.id });
      return;
    }
    const job = store.jobs.get(jobId);
    if (live(job)) return; // A live job waits on nobody (issue #1777): a Continue or a resume took it first.
    const error = record?.evidence.error ?? job?.error ?? 'failed without a reason';
    const h = store.handoffs.create({
      jobId, status: 'open', reason, openedAt: nowIso(), error,
      summary: record?.summary ?? `Needs a person. Failed: ${error.split('\n', 1)[0]}.`, reasons: record?.reasons ?? [],
      ...(record ? { recordId: record.id, decision: record.decision, class: record.cls } : {}),
      ...(record?.problemId ? { problemId: record.problemId } : {}),
    });
    if (record) store.failures.update(record.id, { handoffId: h.id });
    store.events.append({
      type: 'handoff.opened', jobId,
      data: {
        handoffId: h.id, reason, summary: h.summary, notify: o.settings().handoffNotify,
        ...(record ? { recordId: record.id, decision: record.decision, class: record.cls } : {}),
        ...jobPriorityTag(store.jobs, store.settings.getPriorityLanes(), jobId),
      },
    });
  }

  function close(h: Handoff, end: HandoffEnd, nextJobId?: string, resolution?: HandoffResolution): Handoff {
    const closed = store.handoffs.update(h.id, { status: 'closed', closedAt: nowIso(), end, ...(nextJobId ? { nextJobId } : {}), ...(resolution ? { resolution } : {}) });
    const acting = actingOf(resolution);
    store.events.append({
      type: 'handoff.closed', jobId: h.jobId,
      data: { handoffId: h.id, end, ...(nextJobId ? { nextJobId } : {}), ...(resolution ? { resolution: resolution.action } : {}), ...acting },
    });
    return closed;
  }

  /** Hand-offs a person is resolving now: the new job's `job.queued` leaves them to the resolution to close. */
  const resolving = new Set<string>();
  const view = (h: Handoff): HandoffView => handoffView(store, h, o.resumable, o.takesBack);

  /** The pass of `dismissStale` the events asked for, not run yet. */
  let dismissPass: ReturnType<typeof setImmediate> | undefined;

  const openOf = (jobId: string): Handoff | undefined => {
    const h = store.handoffs.forJob(jobId);
    return h?.status === 'open' ? h : undefined;
  };

  /** A new job of the item: the hand-off of the job it runs again closes. The same job queued again: its own, `resumed`. */
  function onQueued(jobId: string): void {
    store.tx(() => {
      const prev = store.jobs.get(jobId)?.rerunOf;
      const h = prev ? openOf(prev) : undefined;
      if (h && !resolving.has(h.id)) close(h, 'run_again', jobId);
    });
    onLiveAgain(jobId);
  }

  /** Its job live again (issue #1777: Continue, Push it, a resume) — not by this hand-off's own Continue: it closes, `resumed`. */
  const onLiveAgain = (jobId: string): void => store.tx(() => {
    const h = openOf(jobId);
    if (h && !resolving.has(h.id) && live(store.jobs.get(jobId))) { close(h, 'resumed'); settleRecord(h, 'retried', LIVE_AGAIN_NOTE, jobId); }
  });

  /** The record a person's resolution settles: run again (`retried`), or resolved without (`resolved`). */
  function settleByPerson(h: Handoff, outcome: 'retried' | 'resolved', note: string, nextJobId?: string): void {
    const r = h.recordId ? store.failures.get(h.recordId) : undefined;
    if (!r || (r.outcome && RAN_AGAIN.includes(r.outcome))) return;
    store.failures.update(r.id, { outcome, outcomeAt: nowIso(), note, pending: undefined, pendingAt: undefined, ...(nextJobId ? { nextJobId } : {}) });
  }

  /** Close it with the resolution, in a tx, unless something closed it meanwhile. */
  function resolveWith(id: string, end: HandoffEnd, resolution: HandoffResolution, nextJobId: string | undefined, then: (h: Handoff) => void): HandoffAction<Handoff> {
    return store.tx((): HandoffAction<Handoff> => {
      const cur = store.handoffs.get(id);
      if (!cur) return { ok: false, reason: 'not_found', message: `hand-off ${id} not found` };
      if (cur.status !== 'open') return { ok: false, reason: 'conflict', message: `hand-off ${id} is already closed` };
      const closed = close(cur, end, nextJobId, resolution);
      then(closed);
      return { ok: true, value: closed };
    });
  }

  /** Dismiss its job's locked entry: no more work. A failure to is logged; the hand-off is closed all the same. */
  function dismissLocked(jobId: string): void {
    const job = store.jobs.get(jobId);
    if (job?.status !== 'failed' || job.dismissedAt !== undefined) return;
    try {
      o.dismiss(job.id);
    } catch (e) {
      o.logger.warn(`hopper: a resolved hand-off left job ${job.id} in the queue: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const resolvable = (id: string, action: HandoffResolve['action']) => resolvableOf(id, store.handoffs.get(id), action, view);

  /** Run its item again, told `brief`: the new job follows the hand-off. */
  async function runAgainWith(h: Handoff, brief: string, resolution: HandoffResolution, note: string): Promise<HandoffAction<{ handoff: Handoff; job?: Job }>> {
    resolving.add(h.id);
    try {
      const result = await o.rerun(h.jobId, 'user', brief, actingOf(resolution));
      if (!result.ok) return { ok: false, reason: result.reason === 'not_found' ? 'not_found' : 'conflict', message: result.message };
      const closed = resolveWith(h.id, 'run_again', resolution, result.job.id, (c) => settleByPerson(c, 'retried', note, result.job.id));
      // Closed meanwhile (its item ran again by another way): the new job stands, the resolution is not kept.
      return closed.ok ? { ok: true, value: { handoff: closed.value, job: result.job } } : closed;
    } finally {
      resolving.delete(h.id);
    }
  }

  /** A locked entry dismissed: forgotten only if a hand-off keeps it, so one opens unless something else ends it. */
  function onDismissed(jobId: string): void {
    store.tx(() => {
      const job = store.jobs.get(jobId);
      if (job?.status !== 'failed' || store.handoffs.forJob(jobId)) return;
      const r = store.failures.forJob(jobId);
      if (r && (r.pending || r.handoffId || (r.outcome && (RAN_AGAIN.includes(r.outcome) || SETTLED.includes(r.outcome))) || (r.outcome === 'held' && r.auto))) return;
      open(jobId, 'dismissed', r);
    });
  }

  function onFinished(jobId: string): void {
    store.tx(() => { const h = openOf(jobId); if (h) close(h, 'finished'); });
  }

  const STALE_NOTE = { superseded: 'a newer job of its item exists', item_closed: 'its item is closed at its source' } as const;

  function dismissStale(): string[] {
    const dismissed: string[] = [];
    // A fixed number of reads for the pass (issue #1411): its transaction, and the reads in it, only for a job it acts on.
    const failed = store.jobs.list({ status: ['failed'], undismissed: true }), newest = newestOfJobs(store, failed);
    for (const job of failed) {
      if (!staleEnd(store, job, newest)) continue;
      try {
        const done = store.tx(() => {
          const cur = store.jobs.get(job.id);
          const stale = cur ? staleEnd(store, cur) : undefined;
          const h = openOf(job.id);
          if (!stale || (h && resolving.has(h.id))) return false;
          if (h) {
            close(h, stale.end, stale.nextJobId);
            settleRecord(h, stale.end, STALE_NOTE[stale.end], stale.nextJobId);
          }
          o.dismiss(job.id, stale.end);
          return true;
        });
        if (done) dismissed.push(job.id);
      } catch (e) {
        o.logger.warn(`hopper: could not dismiss the stale failure of job ${job.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return dismissed;
  }

  /** Its record, still waiting, says what ended it: nothing waits on it any more. */
  function settleRecord(h: Handoff, outcome: FailureOutcome, note: string, nextJobId?: string): void {
    const r = h.recordId ? store.failures.get(h.recordId) : store.failures.forJob(h.jobId);
    if (!r || r.pending || !(r.outcome && SUPERSEDABLE.includes(r.outcome))) return;
    store.failures.update(r.id, { outcome, outcomeAt: nowIso(), note, ...(nextJobId ? { nextJobId } : {}) });
  }

  return {
    afterRecord(record) {
      const why = handoffReason(record);
      if (why) open(record.jobId, why, record);
    },
    catchUp() {
      for (const r of store.failures.list({ limit: CATCH_UP })) {
        if (r.handoffId || !handoffReason(r)) continue;
        store.tx(() => {
          const job = store.jobs.get(r.jobId);
          const cur = store.failures.get(r.id);
          if (!cur || cur.handoffId || job?.status !== 'failed' || job.dismissedAt || !newestOfItem(store, job.id).ok) return;
          open(job.id, handoffReason(cur)!, cur);
        });
      }
    },
    supersede() {
      const records = store.failures.list({ outcome: SUPERSEDABLE, limit: 1_000_000 }).filter((r) => !r.pending), read = passReads(store, records.map((r) => r.jobId));
      for (const r of records) {
        const job = read.jobs.get(r.jobId);
        const newer = job ? newerOf(store, job, read.newest) : undefined;
        if (newer) store.failures.update(r.id, { outcome: 'superseded', outcomeAt: nowIso(), nextJobId: newer, note: 'a newer job of its item exists' });
      }
    },
    settle() {
      const opened = store.handoffs.list({ status: 'open', limit: 1_000_000 }), read = passReads(store, opened.map((h) => h.jobId));
      for (const h of opened) {
        if (!staleOf(store, h, read)) continue;
        store.tx(() => {
          const cur = store.handoffs.get(h.id);
          const stale = cur?.status === 'open' && !resolving.has(cur.id) ? staleOf(store, cur) : undefined;
          if (!cur || !stale) return; // Not one a person is resolving now: its Continue makes its job live before it closes it.
          close(cur, stale.end, stale.nextJobId);
          if (stale.end === 'superseded') settleRecord(cur, 'superseded', 'a newer job of its item exists', stale.nextJobId);
          if (stale.end === 'resumed') settleRecord(cur, 'retried', LIVE_AGAIN_NOTE, cur.jobId);
        });
      }
    },
    checked(id, work) {
      const shipped = store.tx(() => {
        const h = store.handoffs.get(id);
        if (h?.status !== 'open') return undefined;
        const before = h.work ? JSON.stringify({ ...h.work, checkedAt: '' }) : undefined;
        const cur = store.handoffs.update(id, { work });
        const isShipped = workShipped(work);
        if (before !== JSON.stringify({ ...work, checkedAt: '' })) {
          store.events.append({ type: 'handoff.checked', jobId: h.jobId, data: { handoffId: h.id, item: work.item, pullRequests: work.pullRequests.length, shipped: isShipped } });
        }
        if (isShipped) {
          close(cur, 'finished');
          const card = handoffCard(cur, false);
          return { jobId: cur.jobId, result: { summary: card.whatHappened, ...(card.link ? { link: card.link } : {}) } };
        }
        if (work.item === 'closed' || work.item === 'gone') {
          close(cur, 'item_closed');
          settleRecord(cur, 'item_closed', 'its item is closed at its source');
        }
        return undefined;
      });
      // Its job ends finished, and its source is told so in place of the failure.
      if (shipped) o.finishShipped(shipped.jobId, shipped.result);
    },
    dismissStale,
    onEvent(e) {
      const id = e.jobId;
      if (id) {
        const later = (fn: (jobId: string) => void) => setImmediate(() => { if (o.live()) fn(id); });
        if (e.type === 'job.queued') later(onQueued); else if (e.type === 'job.continued') later(onLiveAgain);
        // Only a person's dismissal is forgotten unless a hand-off keeps it: one by itself waits on nobody (issue #1123).
        else if (e.type === 'job.dismissed' && e.data.by === 'user') later(onDismissed);
        else if (e.type === 'job.finished') later(onFinished);
      }
      // After the hand-off a run again closes (onQueued, scheduled first): what the new job, or the item's close, left stale.
      // One pass after the last of the events that came together (issue #1411): a pass each was a pass over every
      // failed job for each job that ended. Moved behind each such event, so it stays after that event's onQueued.
      if (ENDS_STALE.has(e.type)) { clearImmediate(dismissPass); dismissPass = setImmediate(() => { if (o.live()) dismissStale(); }); }
    },
    resolvable,
    async resolve(id, input, by) {
      const allowed = resolvable(id, input.action);
      if (!allowed.ok) return allowed;
      const h = store.handoffs.get(id)!;
      const shown = view(h);
      const job = store.jobs.get(h.jobId);
      const resolution: HandoffResolution = {
        action: input.action, by: by.person, via: by.via, at: nowIso(), ...(input.note ? { note: input.note } : {}), ...(input.link ? { link: input.link } : {}),
        writeBack: job?.source ? 'pending' : 'none',
      };
      const done = (r: HandoffAction<{ handoff: Handoff; job?: Job }>): HandoffAction<{ handoff: HandoffView; job?: Job }> =>
        (r.ok ? { ok: true, value: { handoff: view(r.value.handoff), ...(r.value.job ? { job: r.value.job } : {}) } } : r);
      if (input.action === 'continue' && shown.continueResumes) {
        const brief = handoffBrief(h, 'continue', input.note, true);
        resolving.add(h.id);
        try {
          const result = await o.continueJob(h.jobId, brief, { handoffId: h.id });
          if (!result.ok) return { ok: false, reason: result.reason === 'not_found' ? 'not_found' : 'conflict', message: result.message };
          const closed = resolveWith(h.id, 'continued', { ...resolution, resumed: true }, h.jobId, (c) => settleByPerson(c, 'retried', 'continued by a person', h.jobId));
          return done(closed.ok ? { ok: true, value: { handoff: closed.value, job: result.job } } : closed);
        } finally {
          resolving.delete(h.id);
        }
      }
      if (input.action === 'continue') {
        return done(await runAgainWith(h, handoffBrief(h, 'continue', input.note, false), { ...resolution, resumed: false }, 'continued by a person in a new job'));
      }
      if (input.action === 'fixed') return done(await runAgainWith(h, handoffBrief(h, 'fixed', input.note, false), resolution, 'fixed and run again by a person'));
      const alone = (r: HandoffAction<Handoff>): HandoffAction<{ handoff: Handoff }> => (r.ok ? { ok: true, value: { handoff: r.value } } : r);
      if (input.action === 'done_by_hand') {
        return done(alone(resolveWith(id, 'done_by_hand', resolution, undefined, (c) => {
          settleByPerson(c, 'resolved', 'done by hand');
          // Its job ends finished: the work is done, by a person.
          if (store.jobs.get(c.jobId)?.status !== 'failed') return;
          const result = { summary: 'done by hand', ...(resolution.link ? { link: resolution.link } : {}) };
          store.jobs.update(c.jobId, { status: 'finished', error: undefined, failureCode: undefined, result, finishedAt: nowIso() });
          store.events.append({ type: 'job.finished', jobId: c.jobId, data: { result } });
        })));
      }
      const closed = resolveWith(id, 'wont_do', resolution, undefined, (c) => settleByPerson(c, 'resolved', `won't do${resolution.note ? `: ${resolution.note}` : ''}`));
      if (closed.ok) dismissLocked(closed.value.jobId);
      return done(alone(closed));
    },
    view,
    prune(before) {
      store.handoffs.prune(before);
    },
  };
}
