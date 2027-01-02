// In-memory stand-ins for the sync loop's seams: a JobSource whose behaviour a test scripts, and
// a SourceHost over a minimal store (events, jobs, questions). Only what the sync loop reads.

import type {
  Clock, JobSource, SourceHost, SourceItem, SourceReport, SourceSignal, UserStore,
} from '../../src/domain/ports.ts';
import type { DomainEvent, EventType, Job, Question } from '../../src/domain/types.ts';
import { TERMINAL_STATUSES, isRerunnable } from '../../src/domain/types.ts';

export function item(key: string, over: Partial<SourceItem> = {}): SourceItem {
  return {
    key, url: key, title: `title ${key}`, body: 'body', prompt: 'prompt', env: {}, author: 'me',
    priority: 50, priorityReason: 'default', labels: [], executor: 'test', ...over,
  };
}

export interface World {
  store: UserStore;
  host: SourceHost;
  clock: Clock & { advance(ms: number): void };
  jobs: Map<string, Job>;
  questions: Map<string, Question>;
  calls: { cancel: Array<[string, string]>; refresh: Array<[string, number, string]>; ingest: SourceItem[] };
  emit(type: EventType, jobId: string, data?: Record<string, unknown>, questionId?: string): void;
  patchJob(id: string, patch: Partial<Job>): Job;
  addQuestion(jobId: string, over?: Partial<Question>): Question;
}

export function createWorld(): World {
  let now = Date.parse('2026-10-02T10:00:00Z');
  const clock = { now: () => new Date(now), advance: (ms: number) => { now += ms; } };
  const jobs = new Map<string, Job>();
  const questions = new Map<string, Question>();
  const listeners = new Set<(e: DomainEvent) => void>();
  const calls: World['calls'] = { cancel: [], refresh: [], ingest: [] };
  let seq = 0;
  const iso = () => clock.now().toISOString();

  function emit(type: EventType, jobId: string, data: Record<string, unknown> = {}, questionId?: string) {
    const e: DomainEvent = { seq: ++seq, schemaVersion: 1, id: `e${seq}`, type, at: iso(), jobId, data, ...(questionId ? { questionId } : {}) };
    for (const l of [...listeners]) l(e);
  }

  const arrivals = new Map<string, string>();
  const store = {
    events: {
      append: (n: { type: EventType; jobId?: string; questionId?: string; data: Record<string, unknown> }) => {
        emit(n.type, n.jobId ?? '', n.data, n.questionId);
        return {} as DomainEvent;
      },
      subscribe: (l: (e: DomainEvent) => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
      // No job opened a pull request through the hopper here (issue #1143 reopened): no companion pull request to read.
      recent: () => [],
    },
    jobs: {
      get: (id: string) => jobs.get(id),
      list: () => [...jobs.values()],
      getMany: (ids: readonly string[]) => new Map(ids.flatMap((id) => { const j = jobs.get(id); return j ? [[id, j] as const] : []; })),
      getBySourceKey: (key: string) => [...jobs.values()].filter((j) => j.source?.key === key).at(-1),
    },
    // No work-item ledger here (issue #1067): nothing to record of a pull request's wait.
    workItems: { get: () => undefined },
    // No item snapshot is kept here (issue #662): a work item the engine restores has no approved body (issue #3595).
    itemSnapshots: { get: () => undefined },
    // No hand-off is resolved here: nothing to tell a source (issue #551).
    handoffs: { get: () => undefined, list: () => [] },
    questions: {
      get: (id: string) => questions.get(id),
      list: (f?: { jobId?: string; status?: string[] }) => [...questions.values()]
        .filter((q) => (!f?.jobId || q.jobId === f.jobId) && (!f?.status || f.status.includes(q.status))),
    },
    // Each item's arrival (issue #2228), in memory: the first time each source listed it.
    intakeArrivals: {
      arrive: (source: string, keys: readonly string[], at: string) => {
        for (const k of keys) if (!arrivals.has(`${source} ${k}`)) arrivals.set(`${source} ${k}`, at);
        return new Map(keys.map((k) => [k, arrivals.get(`${source} ${k}`)!]));
      },
    },
    tx: <T>(fn: () => T) => fn(),
  } as unknown as UserStore;

  function patchJob(id: string, patch: Partial<Job>): Job {
    const next = { ...jobs.get(id)!, ...patch };
    jobs.set(id, next);
    return next;
  }

  const host: SourceHost = {
    store,
    // No snapshot is kept here (issue #662): nothing changed since one.
    changedSince: () => undefined,
    answerFromThread: () => false, wakeOnComment: () => false, wakeOnConflict: () => false,
    ingest(it, source, seen) {
      calls.ingest.push(it);
      const known = store.jobs.getBySourceKey(it.key);
      if (known && !isRerunnable(known)) return null;
      if (seen && known?.id !== seen.jobId) return null;
      const id = `job-${jobs.size + 1}`;
      const job = {
        id, spec: { executor: it.executor, payload: {} }, priority: it.priority, approved: false, attempts: 0,
        status: it.invalid ? 'failed' : 'queued', ...(it.invalid ? { error: it.invalid } : {}),
        createdAt: iso(), updatedAt: iso(),
        source: { source: source.name, kind: source.kind, key: it.key },
      } as Job;
      jobs.set(id, job);
      return job;
    },
    cancel(id, reason) {
      calls.cancel.push([id, reason]);
      patchJob(id, { status: 'cancelled' });
      emit('job.cancelled', id, { reason });
    },
    finishWaiting(id, result) {
      if (jobs.get(id)?.status !== 'waiting_on') return;
      patchJob(id, { status: 'finished', result, wait: undefined });
      emit('job.finished', id, { result });
    },
    refresh(id, it) { calls.refresh.push([id, it.priority, it.priorityReason]); return true; },
    finishOperatorLed(id) {
      if (jobs.get(id)?.status !== 'operator_led') return false;
      patchJob(id, { status: 'finished' });
      emit('job.finished', id, { result: 'operator-led work complete' });
      return true;
    },
    finishComplete(id, partlyDone) {
      if (jobs.get(id)?.status !== 'failed') return false;
      patchJob(id, { status: 'finished', error: undefined, ...(partlyDone ? { partlyDone } : {}) });
      emit('job.finished', id, { result: partlyDone ? 'partly done' : 'pull request ready for review', ...(partlyDone ? { partlyDone } : {}) });
      return true;
    },
    finishShipped(id, result) {
      if (jobs.get(id)?.status !== 'failed') return false;
      patchJob(id, { status: 'finished', error: undefined, ...(result ? { result } : {}) });
      emit('job.finished', id, { result: result ?? 'issue closed as complete' });
      return true;
    },
    setSourceState(id, state) {
      const cur = jobs.get(id)!.sourceState ?? {};
      patchJob(id, { sourceState: { ...cur, ...state } });
    },
    rerun(id, it, source) {
      const job = patchJob((host.ingest(it, source) ?? store.jobs.getBySourceKey(it.key)!).id, { rerunOf: id });
      emit('job.rerun', id, { by: 'user' });
      return job;
    },
    rework(id, it, source, rework) {
      patchJob(id, { sourceState: { ...jobs.get(id)!.sourceState, source: rework.state } });
      const job = patchJob((host.ingest(it, source) ?? store.jobs.getBySourceKey(it.key)!).id, { rework: { pullRequest: rework.pullRequest, notes: rework.notes, at: iso() } });
      emit('job.rework_requested', id, { pullRequest: rework.pullRequest, notes: rework.notes, nextJobId: job.id });
      return job;
    },
    continueJob(id, brief, by) {
      if (jobs.get(id)?.status !== 'failed') return { ok: false, reason: 'conflict', message: `job ${id} is not failed` };
      const job = patchJob(id, { status: 'queued', pendingAnswer: brief, continued: { at: iso(), ...by } });
      emit('job.continued', id, { ...by });
      return { ok: true, job };
    },
  };

  function addQuestion(jobId: string, over: Partial<Question> = {}): Question {
    const id = `q${questions.size + 1}`;
    const q: Question = {
      id, jobId, text: 'which?', recentOutput: '', detectedBy: 'marker', status: 'open', tier: 'human', attempts: [],
      notifyCount: 0, createdAt: iso(), updatedAt: iso(), ...over,
    };
    questions.set(id, q);
    return q;
  }

  return { store, host, clock, jobs, questions, calls, emit, patchJob, addQuestion };
}

export interface FakeSource extends JobSource {
  items: SourceItem[];
  signals: SourceSignal[];
  reports: SourceReport[];
  discovers: number;
  discoverError?: Error;
  /** Errors thrown by the next report calls, in order. */
  reportErrors: Error[];
  /** When set, report waits for it before returning. */
  gate?: Promise<void>;
  inFlight: number;
  maxInFlight: number;
}

export function createFakeSource(name = 'fake'): FakeSource {
  const s: FakeSource = {
    name, kind: 'fake', items: [], signals: [], reports: [], discovers: 0, reportErrors: [], inFlight: 0, maxInFlight: 0,
    describe: () => ({ label: 'x' }),
    async discover() {
      s.discovers++;
      if (s.discoverError) throw s.discoverError;
      return [...s.items];
    },
    async check() { const out = s.signals; s.signals = []; return out; },
    async report(r) {
      s.inFlight++;
      s.maxInFlight = Math.max(s.maxInFlight, s.inFlight);
      try {
        if (s.gate) await s.gate;
        const err = s.reportErrors.shift();
        if (err) throw err;
        s.reports.push(r);
        return { [`n${s.reports.length}`]: r.kind };
      } finally { s.inFlight--; }
    },
  };
  return s;
}

export const isTerminal = (j: Job) => TERMINAL_STATUSES.includes(j.status);

/** Let setImmediate-scheduled work and the promise chains it starts run to rest. */
export async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
}
