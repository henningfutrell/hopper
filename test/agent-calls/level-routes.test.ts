// The question and reviewer levels through the agent routes (issue #3329 part 2): a level that runs the local `claude`
// (harness `claude-code`) gets the agent its route picks — by default its own model, as before —; an edited entry, its own
// or its kind's (`questions:*`, `review:*`), changes the model and effort it runs on; a failing agent gives way to the
// fallback, recorded with why; a level of another harness runs as before, with no route. The real store, the levels doubles.
import { describe, expect, it } from 'vitest';
import { createAgentCalls } from '../../src/agent-calls/recorder.ts';
import type { AnswerRequest, EscalationLevel, LevelAgent, ReviewRequest, UserStore } from '../../src/domain/ports.ts';
import { REVIEW_SECTIONS, reviewDocument } from '../../src/domain/types.ts';
import { createQuestionService } from '../../src/questions/index.ts';
import { createReviewService } from '../../src/review/service.ts';
import { fixedClock, spec, useTempStore } from '../store/helpers.ts';

const t = useTempStore();
const config = { read: () => undefined, version: () => 'missing', write: () => false };
const CLAUDE = { harness: 'claude-code', provider: 'anthropic' };
const EDITED = { at: '2026-12-14T00:00:00.000Z', by: 'admin' };
const REPORT = ['Question: What can a machine reach?', 'Findings: the probe reads PATH', 'Sources and evidence: src/machines/probe.ts', 'Confidence: high', 'Open threads: none', 'Next step: none'].join('\n');

function recorder(store: UserStore) {
  let n = 0;
  return createAgentCalls({ repo: store.agentCalls, settings: () => undefined, clock: fixedClock(), id: () => `call-${++n}`, warn: () => undefined, routes: () => store.agentRoutes.list() });
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); expect(ok()).toBe(true); };

/** A level that keeps the agent each request named, and fails for the models in `failing`. */
function levelDouble(harness: string | undefined, failing: string[] = []) {
  const asked: (LevelAgent | undefined)[] = [];
  const level: EscalationLevel = {
    name: 'level-1', model: 'sonnet', ...(harness ? { harness } : {}),
    answer: async (req: AnswerRequest) => {
      asked.push(req.agent);
      const model = req.agent?.model ?? 'sonnet';
      return failing.includes(model) ? { error: `claude exited 1: ${model} is not signed in` } : { answer: 'use postgres', escalate: false, reason: 'the rules say so', confidence: 'high', model: `claude-${model}` };
    },
    review: async (req: ReviewRequest) => {
      asked.push(req.agent);
      return { verdict: 'escalate', notes: 'a person decides', model: `claude-${req.agent?.model ?? 'sonnet'}` };
    },
  };
  return { level, asked };
}

async function ask(store: UserStore, level: EscalationLevel): Promise<string[]> {
  const job = store.jobs.create(spec, 5);
  store.jobs.update(job.id, { status: 'waiting_answer' });
  const answered: string[] = [];
  const svc = createQuestionService({
    store, clock: fixedClock(), levels: () => [level], stageTimeoutMs: 60_000, config, renotifyMs: 60_000, humanTimeoutMs: 600_000, calls: recorder(store),
    answerUrl: (id) => `http://localhost/q/${id}`, onAnswered: (q) => { answered.push(q.answer!); }, onExpired: () => {}, onDismissed: () => {}, onCorrected: () => {},
  });
  const q = store.questions.create({ jobId: job.id, text: 'Which database?', recentOutput: '', detectedBy: 'marker', tier: svc.firstStage() });
  svc.handle(q.id);
  await until(() => answered.length === 1 || store.questions.get(q.id)!.tier === 'human');
  await svc.stop();
  return answered;
}

describe('escalation levels through the agent routes (issue #3329)', () => {
  it('by default a claude-code level runs on its own model, as before, and its record names the questions:* entry', async () => {
    const store = t.open(t.url(), fixedClock());
    expect(store.agentRoutes.list()).toEqual(expect.arrayContaining([{ caller: 'questions:*', tier: 'strong', agent: CLAUDE }, { caller: 'review:*', tier: 'strong', agent: CLAUDE }]));
    const { level, asked } = levelDouble('claude-code');
    expect(await ask(store, level)).toEqual(['use postgres']);
    expect(asked).toEqual([{ model: 'sonnet' }]);
    expect(store.agentCalls.get('call-1')).toMatchObject({
      caller: { subsystem: 'questions:level-1' }, callee: { ...CLAUDE, requestedModel: 'sonnet', model: 'claude-sonnet' }, outcome: 'answered',
      route: { caller: 'questions:level-1', tier: 'strong', entry: 'questions:*', source: 'default' },
    });
    store.close();
  });

  it('an edited entry of its kind sets the model and effort it runs on', async () => {
    const store = t.open(t.url(), fixedClock());
    store.agentRoutes.put({ caller: 'questions:*', tier: 'strong', agent: { ...CLAUDE, model: 'opus' }, edited: EDITED });
    const kind = levelDouble('claude-code');
    await ask(store, kind.level);
    expect(kind.asked).toEqual([{ model: 'opus' }]);
    expect(store.agentCalls.get('call-1')).toMatchObject({ callee: { requestedModel: 'opus' }, route: { entry: 'questions:*', source: 'edited' } });
    store.close();
  });

  it('an edited entry of the level itself wins over its kind\'s', async () => {
    const store = t.open(t.url(), fixedClock());
    store.agentRoutes.put({ caller: 'questions:*', tier: 'strong', agent: { ...CLAUDE, model: 'opus' }, edited: EDITED });
    store.agentRoutes.put({ caller: 'questions:level-1', tier: 'strong', agent: { ...CLAUDE, model: 'haiku', effort: 'low' }, edited: EDITED });
    const own = levelDouble('claude-code');
    await ask(store, own.level);
    expect(own.asked).toEqual([{ model: 'haiku', effort: 'low' }]);
    expect(store.agentCalls.get('call-1')).toMatchObject({ callee: { requestedModel: 'haiku', effort: 'low' }, route: { entry: 'questions:level-1', source: 'edited' } });
    store.close();
  });

  it('a failing agent gives way to the fallback: the level answers on it, one record with why', async () => {
    const store = t.open(t.url(), fixedClock());
    store.agentRoutes.put({ caller: 'questions:*', tier: 'strong', agent: { ...CLAUDE, model: 'opus' }, fallback: { ...CLAUDE, model: 'sonnet' }, edited: EDITED });
    const { level, asked } = levelDouble('claude-code', ['opus']);
    expect(await ask(store, level)).toEqual(['use postgres']);
    expect(asked).toEqual([{ model: 'opus' }, { model: 'sonnet' }]);
    expect(store.agentCalls.list()).toHaveLength(1);
    expect(store.agentCalls.get('call-1')).toMatchObject({
      outcome: 'answered', callee: { ...CLAUDE, requestedModel: 'sonnet', model: 'claude-sonnet' },
      route: { entry: 'questions:*', fallback: { reason: 'opus failed: claude exited 1: opus is not signed in' } },
    });
    store.close();
  });

  it('a reviewer level takes the review:* entry', async () => {
    const store = t.open(t.url(), fixedClock());
    store.agentRoutes.put({ caller: 'review:*', tier: 'strong', agent: { ...CLAUDE, model: 'opus', effort: 'high' }, edited: EDITED });
    store.settings.setReviewSettings('research', { reviewers: ['level-1'], signOff: 'owner', levelRevisions: 1 });
    const job = store.jobs.create(spec, 5);
    const p = store.reviews.research.create({ jobId: job.id, stage: 'level-1', version: { number: 1, text: REPORT, ...reviewDocument('research', REPORT), recentOutput: '', at: '2026-10-02T10:00:00.000Z' } });
    store.jobs.update(job.id, { status: 'waiting_answer', [REVIEW_SECTIONS.research.jobField]: p.id });
    const { level, asked } = levelDouble('claude-code');
    const svc = createReviewService('research', { store, clock: fixedClock(), levels: () => [level], stageTimeoutMs: 60_000, config, onDecided: () => {}, onRevise: () => {}, calls: recorder(store) });
    svc.handle(p.id);
    await until(() => store.reviews.research.get(p.id)!.stage === 'human');
    await svc.stop();
    expect(asked).toEqual([{ model: 'opus', effort: 'high' }]);
    expect(store.agentCalls.get('call-1')).toMatchObject({ caller: { subsystem: 'review:level-1' }, route: { caller: 'review:level-1', entry: 'review:*', source: 'edited' } });
    store.close();
  });

  it('a level of another harness runs as its options say: no agent, no route', async () => {
    const store = t.open(t.url(), fixedClock());
    store.agentRoutes.put({ caller: 'questions:*', tier: 'strong', agent: { ...CLAUDE, model: 'opus' }, edited: EDITED });
    const { level, asked } = levelDouble(undefined);
    expect(await ask(store, level)).toEqual(['use postgres']);
    expect(asked).toEqual([undefined]);
    expect(store.agentCalls.get('call-1')?.route).toBeUndefined();
    expect(store.agentCalls.get('call-1')).toMatchObject({ callee: { requestedModel: 'sonnet' } });
    store.close();
  });
});
