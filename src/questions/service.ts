// The question pipeline (design.md "Question pipeline"): the escalation levels, lowest first. Each
// level answers the question or escalates it to the next level up; above the top level is the
// owner. An answer is checked for risk (issue #679): by the Decider's risk call when it is active, else by the risk
// rules; a risk sends the question to the owner whatever level answered. Then auto-answer may hold it (issue #632,
// ./auto-answer.ts): the guards, a high-priority job when the user holds those, auto-answer off, or a confidence below
// the threshold — each one recorded (issue #679). A person may correct an auto-answer. First of all, a question whose
// answer the facts fix (issue #629) is answered without a model: an allowed permission dialog, or a person's answer
// reused; the risk rules still run. The Decider answers no question (issue #679). The levels are looked up per question
// (a live role), and every reply is validated here: a level that breaks its contract, fails or times out escalates, it
// never answers.
import type { AnswerByHumanResult, Clock, ConfigRecords, EscalationLevel, QuestionService, UserStore } from '../domain/ports.ts';
import type { Logins } from '../logins/index.ts';
import { jobPriorityTag, SIGNED_IN_BY, SIGNED_OUT_MOVE_BY, type Question, type QuestionAttempt, type QuestionRisk, type ReviewKind, type ShiftMode } from '../domain/types.ts';
import { answerHold, correctAutoAnswer, riskCall } from './auto-answer.ts';
import { escalationOf, type Climb, type ToHuman } from './escalation.ts';
import { emitQuestionEvent, type QuestionEventType } from './events.ts';
import { answerFixed, FIXED } from './fixed-answers.ts';
import { forkRuns, forksOf, openOnEndedJobs, unarmed } from './stale.ts'; import { soleLease, type SweepLease } from '../domain/leases.ts';
import { callLevel, jobScopeIn, questionAsked, recordedLevel } from './level-call.ts';
import { resumeAt, startCall } from './calls.ts';
import { levelRequest } from './request.ts';
import { REPLY, check } from './results.ts';
import { tldrData } from '../tldr/service.ts';

export interface QuestionServiceOptions {
  store: UserStore;
  clock: Clock;
  /** The escalation levels now, lowest first; empty: questions go straight to the human. Called per question. */
  levels(): readonly EscalationLevel[];
  /**
   * Ceiling on one level's call. Past it the call is aborted and counts as an error. `calls`: the recorded agent-call API
   * (issue #3319): each level's call is recorded, caller `questions:<level>`. Absent: nothing recorded.
   */
  stageTimeoutMs: number; calls?: import('../domain/agent-calls.ts').AgentCalls;
  /** Where the rules are read, on every ask. */
  config: ConfigRecords;
  renotifyMs: number;
  humanTimeoutMs: number;
  answerUrl: (questionId: string) => string;
  /** Synchronous, called inside the tx that marks the question answered or closed. */
  onAnswered: (q: Question) => void;
  /** Synchronous, called inside the tx that marks the question expired. */
  onExpired: (q: Question) => void;
  /** Synchronous, called inside the tx that marks the question dismissed. */
  onDismissed: (q: Question) => void;
  /**
   * Synchronous, called inside the tx that records a person's correction of an auto-answer (issue #632): the job gets it.
   * `onToHuman`: inside the tx that moves the question to the human stage, once per question (issue #2184).
   */
  onCorrected: (q: Question) => void; onToHuman?: (q: Question, answerUrl: string) => void;
  /** Where a level's run reports a login it waits on (issue #476): never an answer, and never a question of its own. */
  logins?: Logins;
  /** Whether the blast-radius gate keeps a machine: a question raised on one is a guard case. */
  gated?: (machineId: string) => boolean;
  /** The Decider's risk call on every level's answer (issue #679). Absent: the risk rules check every answer. */
  risk?: QuestionRisk;
  /**
   * A level suggested a phase shift (issue #548). Inside the tx recording its reply: the engine shifts the job when the
   * phase-shift settings allow the level — the mode it made — else undefined, and the suggestion is the person's to take.
   */
  onShift?: (q: Question, suggest: { to: ReviewKind; note?: string }, by: string) => ShiftMode | undefined;
  /**
   * The question timers' lease (issue #1627): on two hosts on one database, only its holder arms the human stage's
   * timers and runs the recovery and the sweep; a host that takes it from another arms every open question again. Absent: this host alone.
   */
  lease?: SweepLease;
}

export const HUMAN = 'human';

/** Typed into the job in place of an answer when the owner closes its question. */
export const CLOSED_ANSWER = 'The owner closed this question without answering. Continue on your own judgement; if you cannot, end with HOPPER_FAILED and say why.';

interface Timers { renotify?: NodeJS.Timeout; expiry?: NodeJS.Timeout }

/** The longest delay setTimeout honours; Node fires a longer one after 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

export function createQuestionService(o: QuestionServiceOptions): QuestionService {
  const { store, clock } = o;
  const inflight = new Map<string, AbortController>();
  const timers = new Map<string, Timers>();
  // Whether this host held the lease at its last ask: only then does it arm timers.
  const lease = o.lease ?? soleLease(); let holding = o.lease === undefined;
  const hold = (): { held: boolean; taken: boolean } => { const h = lease.hold(); holding = h.held; if (!h.held) for (const id of [...timers.keys()]) clearTimers(id); return h; };
  const running = new Set<Promise<void>>();
  let stopped = false;
  const iso = () => clock.now().toISOString();

  const emit = (q: Question, type: QuestionEventType, data: Record<string, unknown>) => emitQuestionEvent(store, q, type, data);

  function clearTimers(id: string) {
    const t = timers.get(id);
    if (t) { clearTimeout(t.renotify); clearTimeout(t.expiry); }
    timers.delete(id);
  }

  function abortStage(id: string, reason: string) { inflight.get(id)?.abort(reason); inflight.delete(id); }

  function escalationData(q: Question, target: string, reason: string): Record<string, unknown> {
    // The job's live priority (issue #535): a high-priority question is told apart wherever it goes.
    const base = { target, reason, text: q.text, jobId: q.jobId, ...(q.lapsesAt ? { lapsesAt: q.lapsesAt } : {}), ...jobPriorityTag(store.jobs, store.settings.getPriorityLanes(), q.jobId) };
    if (target !== HUMAN) return base;
    // What a notification leads with (issue #569): the TL;DR, else the agent's own summary; never waited for.
    return { ...base, goal: store.jobs.get(q.jobId)?.spec.goal, answerUrl: o.answerUrl(q.id), notifyCount: q.notifyCount, ...tldrData(store, 'question', q) };
  }

  // ---- the human stage ------------------------------------------------------------------

  // Its job parked (issue #501): the question stays open and answerable, never expires and is not renotified, until re-queued.
  // A fork of it running (issues #548, #570): the same, until the fork's item is decided (resolveFork re-arms it).

  function expire(id: string) {
    store.tx(() => {
      const q = store.questions.get(id);
      if (!q || q.status !== 'open' || q.tier !== HUMAN || store.jobs.get(q.jobId)?.status === 'parked' || forkRuns(store, q)) return;
      const after = clock.now().getTime() - new Date(q.escalatedToHumanAt ?? q.createdAt).getTime();
      const updated = store.questions.update(id, { status: 'expired' });
      emit(updated, 'question.expired', { after_ms: Math.min(after, o.humanTimeoutMs) });
      clearTimers(id);
      o.onExpired(updated);
    });
  }

  function renotify(id: string) {
    store.tx(() => {
      const q = store.questions.get(id);
      if (!q || q.status !== 'open' || q.tier !== HUMAN || store.jobs.get(q.jobId)?.status === 'parked' || forkRuns(store, q)) return;
      const updated = store.questions.update(id, { notifyCount: q.notifyCount + 1, lastNotifiedAt: iso() });
      emit(updated, 'question.escalated', { ...escalationData(updated, HUMAN, 'still unanswered'), renotify: true });
    });
    armHuman(id);
  }

  /**
   * (Re)arm renotify and expiry from the stored times. Expiry wins a tie. Past the timer limit
   * the expiry timer only re-arms, so a far expiry never fires early.
   */
  function armHuman(id: string) {
    clearTimers(id);
    if (!holding) return;
    const q = store.questions.get(id);
    if (!q || q.status !== 'open' || q.tier !== HUMAN || !q.expiresAt || store.jobs.get(q.jobId)?.status === 'parked' || forkRuns(store, q)) return;
    const now = clock.now().getTime();
    const expiresIn = new Date(q.expiresAt).getTime() - now;
    if (expiresIn <= 0) return expire(id);
    const t: Timers = {
      expiry: expiresIn > MAX_TIMER_MS ? setTimeout(() => armHuman(id), MAX_TIMER_MS) : setTimeout(() => expire(id), expiresIn),
    };
    const renotifyIn = Math.max(0, new Date(q.lastNotifiedAt ?? q.createdAt).getTime() + o.renotifyMs - now);
    if (renotifyIn < expiresIn && renotifyIn <= MAX_TIMER_MS) t.renotify = setTimeout(() => renotify(id), renotifyIn);
    timers.set(id, t);
  }

  /**
   * Inside a tx. Moves the question to the human stage and announces it. `to`: why, for the person (issue #679); `kept`: a
   * risk rule or the guard sent it (issue #650).
   */
  function toHuman(q: Question, reason: string, to: ToHuman) {
    const now = clock.now();
    const updated = store.questions.update(q.id, {
      tier: HUMAN, escalatedToHumanAt: now.toISOString(), lastNotifiedAt: now.toISOString(), expiresAt: new Date(now.getTime() + o.humanTimeoutMs).toISOString(),
      notifyCount: 1, escalation: escalationOf(store.questions.get(q.id) ?? q, to), ...(to.kept ? { keptBy: to.kept } : {}),
    });
    const data = escalationData(updated, HUMAN, reason);
    emit(updated, 'question.escalated', data);
    const { target: _target, ...toHumanData } = data;
    // Every hold on the answer (issue #679), by name.
    emit(updated, 'question.escalated_to_human', { ...toHumanData, ...(to.holds ? { holds: to.holds } : {}) });
    o.onToHuman?.(updated, o.answerUrl(updated.id));
    queueMicrotask(() => armHuman(q.id));
  }

  // ---- the escalation levels -------------------------------------------------------------

  /** Inside a tx. The question as it is now, if it is still open at `stage`. */
  function stillAt(id: string, stage: string): Question | undefined {
    const q = store.questions.get(id);
    return q && q.status === 'open' && q.tier === stage ? q : undefined;
  }

  /** Inside a tx. A reply that lost the race (human answer, cancel, restart) is logged under its call's key and ignored. */
  function superseded(id: string, level: EscalationLevel, startedAt: string, callKey: string) {
    if (!store.questions.get(id)) return;
    store.questions.finishAttempt(id, callKey, {
      tier: level.name, role: 'level', ...(level.model ? { model: level.model } : {}), startedAt, finishedAt: iso(), outcome: 'escalated', reason: 'superseded',
    });
  }

  /** Inside a tx. Moves an open question to `stage` and announces it. */
  function enter(q: Question, stage: string, reason: string): Question {
    const updated = q.tier === stage ? q : store.questions.update(q.id, { tier: stage });
    emit(updated, 'question.escalated', escalationData(updated, stage, reason));
    return updated;
  }

  /** One level's call: aborted by cancel, a human answer, shutdown, or the stage timeout; a throw is an error. */
  const call = <T>(id: string, fn: (signal: AbortSignal) => Promise<T>) => callLevel(inflight, id, o.stageTimeoutMs, fn);

  /**
   * One level holds the question: its reply is recorded, then the question is answered, goes to the
   * human (a risk rule hit), or climbs on. Returns why it climbs, or undefined when it does not
   * (answered, at the human stage, or taken from this level meanwhile).
   */
  async function ask(id: string, level: EscalationLevel, number: number, of: number, reason: string): Promise<Climb | undefined> {
    const entered = store.tx((): Question | undefined => {
      const q = store.questions.get(id);
      return q && q.status === 'open' ? enter(q, level.name, reason) : undefined;
    });
    if (!entered) return undefined;
    const req = levelRequest(o, entered, number, of, level.name, () => !stopped);
    const startedAt = iso();
    const callKey = store.tx(() => startCall(store, id, level, startedAt));
    const replied = await call(id, recordedLevel({ calls: o.calls, subsystem: 'questions', level, scope: jobScopeIn(store, entered.jobId), timeoutMs: o.stageTimeoutMs }, questionAsked(req), (signal, agent) => level.answer(agent ? { ...req, agent } : req, signal)));
    if (stopped) return undefined;
    const reply = check(REPLY, 'reply', replied);
    // The risk call (issue #679) on an answer the level does not escalate: before the tx, as it calls out.
    const risk = reply.ok && !reply.value.escalate && reply.value.answer !== undefined ? await riskCall(o.risk, store, entered, level.name, reply.value.answer) : undefined;
    if (stopped) return undefined;
    return store.tx((): Climb | undefined => {
      const q = stillAt(id, level.name);
      if (!q) return void superseded(id, level, startedAt, callKey);
      const model = (reply.ok ? reply.value.model : undefined) ?? level.model;
      const machine = reply.ok ? reply.value.machine : undefined;
      const base: QuestionAttempt = { tier: level.name, role: 'level', ...(model ? { model } : {}), ...(machine ? { machine } : {}), startedAt, finishedAt: iso(), outcome: 'escalated' };
      if (!reply.ok) {
        store.questions.finishAttempt(id, callKey, { ...base, error: reply.error, reason: 'error' });
        return { why: `${level.name} failed: ${reply.error}`, reason: 'no_answer' };
      }
      const { answer, escalate, reason: why, suggest, confidence } = reply.value;
      const replyFields = { ...(answer === undefined ? {} : { answer }), escalate, reason: why, ...(confidence ? { confidence } : {}), ...(suggest ? { suggest } : {}) };
      // A suggested phase shift (issue #548): made by the level where the settings allow it, else shown to the person.
      // A fork leaves the question open for its result, with a person, who may still answer it first.
      const mode = suggest && o.onShift?.(q, suggest, level.name);
      if (mode) {
        store.questions.finishAttempt(id, callKey, { ...base, ...replyFields, outcome: 'accepted' });
        if (mode === 'fork') toHuman(store.questions.get(id)!, `${level.name} forked ${suggest.to === 'research' ? 'research' : 'a proposal'}: the question waits for its result`, { reason: 'fork' });
        return undefined;
      }
      if (suggest && !q.suggestion) store.questions.update(id, { suggestion: { ...suggest, by: level.name } });
      if (escalate || answer === undefined) {
        store.questions.finishAttempt(id, callKey, { ...base, ...replyFields });
        return { why: `${level.name}: ${why}`, reason: escalate ? 'frontier_escalated' : 'no_answer' };
      }
      // The level answers. The risk check runs on the question and the answer to be typed; a risk goes to the owner, past
      // every level above: no model approves what the risk check or the guards hold. Then auto-answer (issue #632) may hold
      // it for a person, or, below the threshold, for the next level.
      const { riskRules, riskCheck, hold } = answerHold({ store, q, answer, level: level.name, top: number >= of, confidence, gated: o.gated, risk });
      store.questions.finishAttempt(id, callKey, { ...base, ...replyFields, riskRules, riskCheck, ...(hold ? { holds: hold.holds } : { outcome: 'accepted' as const }) });
      if (hold) return hold.to === 'next' ? { why: hold.why, reason: hold.reason } : void toHuman(q, hold.why, hold);
      const updated = store.questions.update(id, { status: 'answered', answer, answeredBy: level.name });
      emit(updated, 'question.answered', { by: level.name, answer, auto: true, ...(confidence ? { confidence } : {}) });
      o.onAnswered(updated);
      return undefined;
    });
  }

  /** A fixed answer (issue #629) is announced and resumes the job. */
  const answeredBy = (by: string) => (q: Question) => { emit(q, 'question.answered', { by, answer: q.answer! }); o.onAnswered(q); };

  async function run(id: string, reason: string, resume = false): Promise<void> {
    if (stopped) return;
    if (answerFixed({ store, iso, human: HUMAN, toHuman, answered: answeredBy(FIXED) }, id)) return;
    const levels = [...o.levels()];
    let climb: Climb = { why: reason, reason: 'no_answer' };
    let from = 0;
    if (resume) ({ from, climb } = store.tx(() => resumeAt(store, iso(), id, levels, climb)));
    for (const [i, level] of levels.entries()) {
      if (i < from) continue;
      const next = await ask(id, level, i + 1, levels.length, climb.why);
      if (next === undefined) return;
      climb = next;
    }
    // Past the top level (or no levels at all): the owner, told why the top level let it go.
    store.tx(() => {
      const q = store.questions.get(id);
      if (q && q.status === 'open') toHuman(q, levels.length === 0 ? 'no escalation levels configured' : climb.why, { reason: climb.reason });
    });
  }

  function start(id: string, reason: string, resume = false) {
    const p: Promise<void> = run(id, reason, resume)
      .catch((err: unknown) => console.error(`question ${id}: pipeline failed`, err))
      .finally(() => running.delete(p));
    running.add(p);
  }

  /**
   * Inside a tx. The owner settles an open question — their answer, or the close text — over any level in flight; the
   * caller decides what the job does. `by` (issue #548): a level's switch, or a fork's accepted result, settles it too.
   */
  function settle(q: Question, answer: string, status: 'answered' | 'closed', via?: 'pane', by = HUMAN, reason?: string): Question {
    abortStage(q.id, 'superseded');
    clearTimers(q.id);
    const at = iso();
    store.questions.addAttempt(q.id, {
      tier: by, role: by === HUMAN || by.startsWith('thread:') ? 'human' : by.startsWith('fork:') ? 'fork' : by === SIGNED_IN_BY || by === SIGNED_OUT_MOVE_BY ? 'fixed' : 'level', startedAt: at, finishedAt: at, answer, outcome: 'accepted',
      ...(reason ? { reason } : status === 'closed' ? { reason: 'closed without answering' } : via ? { reason: 'answered in the pane' } : {}),
    });
    const updated = store.questions.update(q.id, { status, answer, answeredBy: by });
    if (status === 'closed') emit(updated, 'question.closed', { answer });
    else emit(updated, 'question.answered', { by, answer, ...(via ? { via } : {}) });
    return updated;
  }

  function byHuman(id: string, answer: string, status: 'answered' | 'closed'): AnswerByHumanResult {
    return store.tx(() => {
      const q = store.questions.get(id);
      if (!q) return { ok: false as const, reason: 'not_found' as const };
      // Idempotent per question (issue #459): the owner's same answer again — a retry, a second click — is the
      // question as it is, with no second attempt, event or resume.
      if (status === 'answered' && q.status === 'answered' && q.answeredBy === HUMAN && q.answer === answer) return { ok: true as const, question: q };
      if (q.status !== 'open') return { ok: false as const, reason: 'not_open' as const };
      const updated = settle(q, answer, status);
      o.onAnswered(updated);
      return { ok: true as const, question: updated };
    });
  }

  return {
    firstStage: () => o.levels()[0]?.name ?? HUMAN,

    handle(id) {
      start(id, 'asked');
    },

    answerByHuman: (id, answer) => byHuman(id, answer, 'answered'),
    closeByHuman: (id) => byHuman(id, CLOSED_ANSWER, 'closed'),

    settleWith(id, answer, by, reason) {
      return store.tx(() => {
        const q = store.questions.get(id);
        if (q?.status !== 'open') return undefined;
        const updated = settle(q, answer, 'answered', undefined, by, reason);
        o.onAnswered(updated);
        return updated;
      });
    },

    dismissByHuman(id) {
      return store.tx(() => {
        const q = store.questions.get(id);
        if (!q) return { ok: false as const, reason: 'not_found' as const };
        if (q.status !== 'open') return { ok: false as const, reason: 'not_open' as const };
        abortStage(id, 'superseded');
        clearTimers(id);
        const updated = store.questions.update(id, { status: 'dismissed' });
        emit(updated, 'question.dismissed', {});
        o.onDismissed(updated);
        return { ok: true as const, question: updated };
      });
    },

    correct: (id, answer, by) => correctAutoAnswer({ store, at: iso(), onCorrected: o.onCorrected }, id, answer, by),

    markSeen(id) {
      const q = store.questions.get(id);
      if (!q) return { ok: false as const, reason: 'not_found' as const };
      return { ok: true as const, question: q.seenAt ? q : store.questions.update(id, { seenAt: iso() }) };
    },

    answeredInPane(id, answer) {
      return store.tx(() => {
        const q = store.questions.get(id);
        return q?.status === 'open' ? settle(q, answer, 'answered', 'pane') : undefined;
      });
    },

    lapsedInPane(id) {
      return store.tx(() => {
        const q = store.questions.get(id);
        if (q?.status !== 'open' || !q.lapsesAt) return undefined;
        abortStage(id, 'superseded');
        clearTimers(id);
        const updated = store.questions.update(id, { status: 'lapsed' });
        emit(updated, 'question.lapsed', { lapsesAt: q.lapsesAt });
        return updated;
      });
    },

    cancel(id) {
      store.tx(() => {
        const q = store.questions.get(id);
        if (!q || q.status !== 'open') return;
        abortStage(id, 'cancel');
        clearTimers(id);
        // Said, so every view drops it from the open questions (issue #1457).
        emit(store.questions.update(id, { status: 'cancelled' }), 'question.cancelled', {});
      });
    },

    // armHuman arms only an open question at the human stage; the expiry written to any other is never read.
    unparked(id) {
      if (store.questions.get(id)?.tier === HUMAN) store.questions.update(id, { expiresAt: new Date(clock.now().getTime() + o.humanTimeoutMs).toISOString(), lastNotifiedAt: iso(), waitRestartedAt: iso() });
      armHuman(id);
    },

    // A question at the human stage left with no timers — its fork ended without a decision (issue #570) — waits on a person
    // again, its timeout from now, as when the fork's item is rejected.
    // A question with no timers and no fork was armed on the host that held the lease before (issue #1627): armed again, its times kept.
    sweep() {
      const h = hold(); if (!h.held) return; if (h.taken) this.recover(); for (const q of openOnEndedJobs(store)) this.cancel(q.id);
      for (const q of unarmed(store, timers, HUMAN)) if (forksOf(store, q).length) this.unparked(q.id); else armHuman(q.id); },

    recover() {
      if (!hold().held) return;
      // What a restart, or the build before, left open with nothing waiting on it (issue #529): cancelled, not asked again.
      for (const q of openOnEndedJobs(store)) this.cancel(q.id);
      for (const q of store.questions.list({ status: ['open'] })) {
        if (q.tier !== HUMAN) start(q.id, 'restarted after a daemon restart', true);
        else if (q.expiresAt) armHuman(q.id);
        // Created at the human stage (no levels), the daemon stopped before it was announced.
        else store.tx(() => toHuman(q, 'no escalation levels configured', { reason: 'no_answer' }));
      }
    },

    async stop() {
      stopped = true; for (const id of [...inflight.keys()]) abortStage(id, 'shutdown');
      for (const id of [...timers.keys()]) clearTimers(id);
      await Promise.all([...running]);
    },
  };
}
