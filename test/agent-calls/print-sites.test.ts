// The hopper's own print calls through the recorded agent-call API (issue #3319): a fence of a job's prompt, of a read
// through the GitHub proxy and of a comment that ends a job's wait, a triage, a TL;DR and a completion model review each
// write one supporting record with its caller, its job, the prompt and the answer; the call and its answer are as before.
// The real store, the `claude` CLI a double at its seam.
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createAgentCalls } from '../../src/agent-calls/recorder.ts';
import { createClaudeReviewWriter } from '../../src/completion-reviews/model.ts';
import type { AgentCallDialogue } from '../../src/domain/agent-calls.ts';
import type { UserStore } from '../../src/domain/ports.ts';
import { NO_SECURITY_CONTROLS } from '../../src/domain/security-controls.ts';
import type { Job } from '../../src/domain/types.ts';
import { createCommentNotes } from '../../src/fencing/comment.ts';
import { createClaudeFenceWriter, createClaudeTriageWriter, FENCE_MODEL } from '../../src/fencing/model.ts';
import { createProxyReadFence } from '../../src/fencing/proxy-reads.ts';
import type { claudePrint, ClaudePrintOptions } from '../../src/plugins/claude-print.ts';
import { createHaikuWriter } from '../../src/tldr/haiku.ts';
import { createTldrs } from '../../src/tldr/service.ts';
import { fixedClock, spec, useTempStore } from '../store/helpers.ts';

const t = useTempStore();
const RESULT = { total_cost_usd: 0.002, modelUsage: { 'claude-haiku-5-5': { inputTokens: 40, outputTokens: 6, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } } };
const REPO = 'octo/tools';

/** A print runner that answers `said` and keeps what it was asked. */
function fakePrint(said: Record<string, unknown>) {
  const asked: { options: ClaudePrintOptions; prompt: string }[] = [];
  const print = (async (options: ClaudePrintOptions, _schema: unknown, prompt: string) => {
    asked.push({ options, prompt });
    if (!('error' in said)) options.onResult?.(RESULT);
    return said;
  }) as unknown as typeof claudePrint;
  return { print, asked };
}

function recorder(store: UserStore) {
  let n = 0;
  return createAgentCalls({ repo: store.agentCalls, settings: () => undefined, clock: fixedClock(), id: () => `call-${++n}`, warn: () => undefined });
}

const dialogueOf = (store: UserStore, id: string): AgentCallDialogue => JSON.parse(gunzipSync(store.agentCalls.dialogue(id)!).toString('utf8')) as AgentCallDialogue;
const answerOf = (store: UserStore, id: string): string | undefined => {
  const part = dialogueOf(store, id).turns[0]?.parts[0];
  return part?.kind === 'text' ? part.text : undefined;
};
const job = { id: 'j1', source: { kind: 'github', repo: REPO, number: 7, key: 'https://github.com/octo/tools/issues/7', assignee: 'owner' } } as unknown as Job;
const fakeStore = { settings: { getSecurityControls: () => ({ ...NO_SECURITY_CONTROLS, repos: { [REPO]: { fencing: true } } }) }, events: { append: () => undefined }, tx: <T>(fn: () => T): T => fn() };
const comment = { id: 9, author: 'stranger', createdAt: '2026-12-03T00:00:00Z', body: 'The sets time out.', url: 'https://github.com/octo/tools/issues/7#issuecomment-9' };

describe('the hopper\'s print calls, recorded (issue #3319)', () => {
  it('a fence of a job\'s prompt: one record, caller fencing, with its job, the prompt and the answer', async () => {
    const store = t.open(t.url());
    const { print, asked } = fakePrint({ summary: 'A fix for the sets.', flags: [], model: 'claude-haiku-5-5' });
    const writer = createClaudeFenceWriter({ cwd: '/w', calls: recorder(store), print });
    expect(await writer('Fence this.', new AbortController().signal, { scope: { jobId: 'j1', repo: REPO } })).toEqual({ summary: 'A fix for the sets.', flags: [], model: 'claude-haiku-5-5' });
    expect(asked[0]).toMatchObject({ prompt: 'Fence this.', options: { model: FENCE_MODEL, cwd: '/w' } });
    expect(store.agentCalls.list().map((r) => r.id)).toEqual(['call-1']);
    expect(store.agentCalls.get('call-1')).toMatchObject({
      class: 'supporting', caller: { subsystem: 'fencing', actor: { kind: 'hopper' } }, scope: { jobId: 'j1', repo: REPO }, outcome: 'answered',
      callee: { harness: 'claude-code', provider: 'anthropic', requestedModel: FENCE_MODEL, model: 'claude-haiku-5-5' }, use: { input: 40, output: 6, costUsd: 0.002 },
    });
    expect(dialogueOf(store, 'call-1').turns[0]?.prompt).toBe('Fence this.');
    expect(answerOf(store, 'call-1')).toBe('{"summary":"A fix for the sets.","flags":[]}');
    store.close();
  });

  it('a fence of a proxy read and of a wake comment: callers fencing:proxy-read and fencing:comment, with the job', async () => {
    const store = t.open(t.url());
    const calls = recorder(store);
    const writer = createClaudeFenceWriter({ cwd: '/w', calls, print: fakePrint({ summary: 'Sets time out.', flags: [] }).print });
    const fence = createProxyReadFence({ store: fakeStore as never, writer, logger: { warn: () => {} } });
    await fence(job, 'issue.comments', REPO, { number: 7, url: 'https://github.com/octo/tools/issues/7', comments: [comment] }, 'owner');
    const note = createCommentNotes({ store: fakeStore as never, writer, logger: { warn: () => {} } });
    await note(job, { for: 'the base change' }, { ...comment, association: 'MEMBER' });
    const scope = { jobId: 'j1', repo: REPO, issue: `${REPO}#7` };
    expect(store.agentCalls.get('call-1')).toMatchObject({ class: 'supporting', caller: { subsystem: 'fencing:proxy-read' }, scope, outcome: 'answered' });
    expect(store.agentCalls.get('call-2')).toMatchObject({ class: 'supporting', caller: { subsystem: 'fencing:comment' }, scope, outcome: 'answered' });
    expect(dialogueOf(store, 'call-1').turns[0]?.prompt).toContain('The sets time out.');
    store.close();
  });

  it('a failed fence is recorded with its outcome, and answered { error } as before', async () => {
    const store = t.open(t.url());
    const writer = createClaudeFenceWriter({ cwd: '/w', calls: recorder(store), print: fakePrint({ error: 'timeout after 60000ms' }).print });
    expect(await writer('x', new AbortController().signal)).toEqual({ error: 'timeout after 60000ms' });
    expect(store.agentCalls.get('call-1')).toMatchObject({ caller: { subsystem: 'fencing' }, outcome: 'timeout', error: 'timeout after 60000ms' });
    store.close();
  });

  it('a triage: caller triage, with the card\'s repository, the prompt and the answer', async () => {
    const store = t.open(t.url());
    const said = { summary: 'Asks for a fix.', flags: [], rank: 'normal', reason: 'plain' };
    const writer = createClaudeTriageWriter({ cwd: '/w', calls: recorder(store), print: fakePrint(said).print });
    expect(await writer('Triage this.', new AbortController().signal, { scope: { repo: REPO } })).toEqual(said);
    expect(store.agentCalls.get('call-1')).toMatchObject({ class: 'supporting', caller: { subsystem: 'triage' }, scope: { repo: REPO }, outcome: 'answered' });
    expect(answerOf(store, 'call-1')).toBe(JSON.stringify(said));
    store.close();
  });

  it('a TL;DR of a long question: caller tldr, with the question\'s job, the prompt and the answer', async () => {
    const store = t.open(t.url(), fixedClock());
    const j = store.jobs.create(spec, 5);
    const long = ['## Branch', '', 'Which branch do I rebase onto?', '', ...Array.from({ length: 8 }, (_, i) => `${i + 1}. branch \`b${i}\`: an option.`)].join('\n');
    store.questions.create({ jobId: j.id, text: long, recentOutput: '', detectedBy: 'marker', tier: 'human' });
    const writer = createHaikuWriter({ cwd: '/w', calls: recorder(store), print: fakePrint({ tldr: 'Pick a branch.' }).print });
    const tldrs = createTldrs({ store, clock: fixedClock(), logger: { warn: () => {} }, sweepMs: 60_000, timeoutMs: 5_000, writer });
    await tldrs.sweep();
    await tldrs.stop();
    expect(store.agentCalls.list().map((r) => [r.caller.subsystem, r.class, r.scope.jobId])).toEqual([['tldr', 'supporting', j.id]]);
    expect(dialogueOf(store, 'call-1').turns[0]?.prompt).toContain('Which branch do I rebase onto?');
    expect(answerOf(store, 'call-1')).toBe('{"tldr":"Pick a branch."}');
    store.close();
  });

  it('a completion model review: caller completion-review, with its job, the prompt, the answer and the cost', async () => {
    const store = t.open(t.url());
    const said = { verdict: 'fine', hopperDefect: false, summary: 'It went well.', suggestions: [] };
    const writer = createClaudeReviewWriter({ cwd: '/w', calls: recorder(store), print: fakePrint(said).print });
    await writer('Review this job.', 'sonnet', new AbortController().signal, { scope: { jobId: 'j1' } });
    expect(store.agentCalls.get('call-1')).toMatchObject({
      class: 'supporting', caller: { subsystem: 'completion-review' }, scope: { jobId: 'j1' }, callee: { requestedModel: 'sonnet' }, outcome: 'answered', use: { costUsd: 0.002 },
    });
    expect(dialogueOf(store, 'call-1').turns[0]?.prompt).toBe('Review this job.');
    expect(answerOf(store, 'call-1')).toBe(JSON.stringify(said));
    store.close();
  });
});
