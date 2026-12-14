// The question levels, the reviewer levels and Jev through the recorded agent-call API (issue #3319): a level's answer to a
// question, a level's review and each Jev decider call (every decision point, and the risk call) write one supporting record
// with its caller, its job, what it was given and what it answered; the decision is as before. The real store, the levels
// and Jev doubles at their seams.
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createAgentCalls } from '../../src/agent-calls/recorder.ts';
import type { AgentCallDialogue } from '../../src/domain/agent-calls.ts';
import type { EscalationLevel, UserStore } from '../../src/domain/ports.ts';
import { DECISION_POINTS, REVIEW_SECTIONS, reviewDocument, type JevChooser } from '../../src/domain/types.ts';
import { createMinorDecisions } from '../../src/minor-decisions/index.ts';
import { createQuestionService } from '../../src/questions/index.ts';
import { createReviewService } from '../../src/review/service.ts';
import { fixedClock, spec, useTempStore } from '../store/helpers.ts';

const t = useTempStore();
const config = { read: () => undefined, version: () => 'missing', write: () => false };
const REPORT = ['Question: What can a machine reach?', 'Findings: the probe reads PATH', 'Sources and evidence: src/machines/probe.ts', 'Confidence: high', 'Open threads: none', 'Next step: none'].join('\n');

function recorder(store: UserStore) {
  let n = 0;
  return createAgentCalls({ repo: store.agentCalls, settings: () => undefined, clock: fixedClock(), id: () => `call-${++n}`, warn: () => undefined });
}
const dialogueOf = (store: UserStore, id: string): AgentCallDialogue => JSON.parse(gunzipSync(store.agentCalls.dialogue(id)!).toString('utf8')) as AgentCallDialogue;
const answerOf = (store: UserStore, id: string): string | undefined => {
  const part = dialogueOf(store, id).turns[0]?.parts[0];
  return part?.kind === 'text' ? part.text : undefined;
};
const until = async (ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); expect(ok()).toBe(true); };

const level: EscalationLevel = {
  name: 'level-1', model: 'sonnet',
  answer: async () => ({ answer: 'use postgres', escalate: false, reason: 'the rules say so', confidence: 'high', model: 'claude-sonnet-5-5' }),
  review: async () => ({ verdict: 'escalate', notes: 'a person decides', model: 'claude-sonnet-5-5' }),
};

describe('escalation levels, recorded (issue #3319)', () => {
  it('a level\'s answer to a question: one record, caller questions:<level>, with its job, the question and the reply', async () => {
    const store = t.open(t.url(), fixedClock());
    const job = store.jobs.create(spec, 5);
    store.jobs.update(job.id, { status: 'waiting_answer' });
    const answered: string[] = [];
    const svc = createQuestionService({
      store, clock: fixedClock(), levels: () => [level], stageTimeoutMs: 60_000, config, renotifyMs: 60_000, humanTimeoutMs: 600_000, calls: recorder(store),
      answerUrl: (id) => `http://localhost/q/${id}`, onAnswered: (q) => { answered.push(q.answer!); }, onExpired: () => {}, onDismissed: () => {}, onCorrected: () => {},
    });
    const q = store.questions.create({ jobId: job.id, text: 'Which database?', recentOutput: 'line1', detectedBy: 'marker', tier: svc.firstStage() });
    svc.handle(q.id);
    await until(() => answered.length === 1);
    await svc.stop();
    expect(answered).toEqual(['use postgres']);
    expect(store.agentCalls.list().map((r) => r.id)).toEqual(['call-1']);
    expect(store.agentCalls.get('call-1')).toMatchObject({
      class: 'supporting', caller: { subsystem: 'questions:level-1', actor: { kind: 'hopper' } }, scope: { jobId: job.id }, outcome: 'answered',
      callee: { requestedModel: 'sonnet', model: 'claude-sonnet-5-5' },
    });
    expect(JSON.parse(dialogueOf(store, 'call-1').turns[0]!.prompt!)).toMatchObject({ question: 'Which database?', level: { number: 1, of: 1 } });
    expect(JSON.parse(answerOf(store, 'call-1')!)).toEqual({ answer: 'use postgres', escalate: false, reason: 'the rules say so', confidence: 'high' });
    store.close();
  });

  it('a level\'s review: one record, caller review:<level>, with its job, the version and the verdict', async () => {
    const store = t.open(t.url(), fixedClock());
    store.settings.setReviewSettings('research', { reviewers: ['level-1'], signOff: 'owner', levelRevisions: 1 });
    const job = store.jobs.create(spec, 5);
    const p = store.reviews.research.create({ jobId: job.id, stage: 'level-1', version: { number: 1, text: REPORT, ...reviewDocument('research', REPORT), recentOutput: '', at: '2026-10-02T10:00:00.000Z' } });
    store.jobs.update(job.id, { status: 'waiting_answer', [REVIEW_SECTIONS.research.jobField]: p.id });
    const svc = createReviewService('research', { store, clock: fixedClock(), levels: () => [level], stageTimeoutMs: 60_000, config, onDecided: () => {}, onRevise: () => {}, calls: recorder(store) });
    svc.handle(p.id);
    await until(() => store.reviews.research.get(p.id)!.stage === 'human');
    await svc.stop();
    expect(store.agentCalls.get('call-1')).toMatchObject({ class: 'supporting', caller: { subsystem: 'review:level-1' }, scope: { jobId: job.id }, outcome: 'answered' });
    expect(JSON.parse(dialogueOf(store, 'call-1').turns[0]!.prompt!)).toMatchObject({ kind: 'research', item: p.id, version: { number: 1, text: REPORT } });
    expect(JSON.parse(answerOf(store, 'call-1')!)).toEqual({ verdict: 'escalate', notes: 'a person decides' });
    store.close();
  });

  it('a level whose reply is an error is recorded as an error', async () => {
    const store = t.open(t.url(), fixedClock());
    const job = store.jobs.create(spec, 5);
    store.jobs.update(job.id, { status: 'waiting_answer' });
    const failing: EscalationLevel = { name: 'level-1', answer: async () => ({ error: 'claude exited 1' }) };
    const svc = createQuestionService({
      store, clock: fixedClock(), levels: () => [failing], stageTimeoutMs: 60_000, config, renotifyMs: 60_000, humanTimeoutMs: 600_000, calls: recorder(store),
      answerUrl: (id) => `http://localhost/q/${id}`, onAnswered: () => {}, onExpired: () => {}, onDismissed: () => {}, onCorrected: () => {},
    });
    const q = store.questions.create({ jobId: job.id, text: 'Which database?', recentOutput: '', detectedBy: 'marker', tier: svc.firstStage() });
    svc.handle(q.id);
    await until(() => store.questions.get(q.id)!.tier === 'human');
    await svc.stop();
    expect(store.agentCalls.get('call-1')).toMatchObject({ caller: { subsystem: 'questions:level-1' }, outcome: 'error', error: 'claude exited 1' });
    store.close();
  });

  it('a level\'s tokens and cost go on its record only (issue #3321): the reply goes on without them', async () => {
    const store = t.open(t.url(), fixedClock());
    const job = store.jobs.create(spec, 5);
    store.jobs.update(job.id, { status: 'waiting_answer' });
    const use = { input: 10, output: 20, cacheRead: 30, cacheWrite: 40, costUsd: 0.12 };
    const metered: EscalationLevel = { name: 'level-1', model: 'sonnet', answer: async () => ({ answer: 'use postgres', escalate: false, reason: 'the rules say so', confidence: 'high', use }) };
    const answered: string[] = [];
    const svc = createQuestionService({
      store, clock: fixedClock(), levels: () => [metered], stageTimeoutMs: 60_000, config, renotifyMs: 60_000, humanTimeoutMs: 600_000, calls: recorder(store),
      answerUrl: (id) => `http://localhost/q/${id}`, onAnswered: (q) => { answered.push(q.answer!); }, onExpired: () => {}, onDismissed: () => {}, onCorrected: () => {},
    });
    const q = store.questions.create({ jobId: job.id, text: 'Which database?', recentOutput: 'line1', detectedBy: 'marker', tier: svc.firstStage() });
    svc.handle(q.id);
    await until(() => answered.length === 1);
    await svc.stop();
    expect(store.agentCalls.get('call-1')?.use).toEqual(use);
    expect(JSON.parse(answerOf(store, 'call-1')!)).not.toHaveProperty('use');
    expect(JSON.stringify(store.questions.get(q.id))).not.toContain('cacheRead');
    store.close();
  });
});

describe('Jev decider calls, recorded (issue #3319)', () => {
  const jev: JevChooser = {
    available: () => ({ available: true }),
    pick: async (ask) => ({ ok: true, pick: ask.options[0]!.id, confidence: 0.9 }),
    choose: async () => ({ ok: true, picks: { risk: { pick: 'none', confidence: 0.9 } } }),
    check: async () => ({ ok: true }),
  };

  it('each decision point: one record, caller jev:<point>, with the job, the options, the facts and the pick', async () => {
    const store = t.open(t.url(), fixedClock());
    const job = store.jobs.create(spec, 5);
    const decisions = createMinorDecisions({ store, clock: fixedClock(), jev, typesafeKey: () => ({ set: true }) as never, timeoutMs: 5_000, logger: { warn: () => {} }, calls: recorder(store) });
    const points = DECISION_POINTS.filter((p) => p !== 'question-risk');
    for (const point of points) {
      const out = await decisions.decide({ point, instructions: `Decide ${point}.`, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], state: { fact: point }, jobId: job.id, consequential: [] });
      expect(out).toMatchObject({ asked: true, pick: 'a' });
    }
    const kept = store.agentCalls.list({ jobId: job.id }).reverse();
    expect(kept.map((r) => [r.caller.subsystem, r.class, r.outcome])).toEqual(points.map((p) => [`jev:${p}`, 'supporting', 'answered']));
    expect(kept[0]!.callee).toMatchObject({ provider: 'typesafe' });
    expect(JSON.parse(dialogueOf(store, kept[0]!.id).turns[0]!.prompt!)).toEqual({ point: points[0], instructions: `Decide ${points[0]}.`, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], state: { fact: points[0] } });
    expect(JSON.parse(answerOf(store, kept[0]!.id)!)).toEqual({ ok: true, pick: 'a', confidence: 0.9 });
    store.close();
  });

  it('the risk call on a level\'s answer: caller jev:question-risk, with the job, the facts and the picks', async () => {
    const store = t.open(t.url(), fixedClock());
    const job = store.jobs.create(spec, 5);
    const decisions = createMinorDecisions({ store, clock: fixedClock(), jev, typesafeKey: () => ({ set: true }) as never, timeoutMs: 5_000, logger: { warn: () => {} }, calls: recorder(store) });
    await decisions.risk({ jobId: job.id, questionId: 'q1', question: 'May I add it?', answer: 'yes', level: 'level-1', goal: 'ship', rules: [] });
    const [r] = store.agentCalls.list({ jobId: job.id });
    expect(r).toMatchObject({ class: 'supporting', caller: { subsystem: 'jev:question-risk' }, outcome: 'answered' });
    expect(JSON.parse(dialogueOf(store, r!.id).turns[0]!.prompt!)).toMatchObject({ state: { question: 'May I add it?', answer: 'yes' } });
    expect(answerOf(store, r!.id)).toContain('"risk"');
    store.close();
  });
});
