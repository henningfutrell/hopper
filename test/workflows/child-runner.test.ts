// Issue #3217 part 2: the `child-issue` stage runner with fakes at its seams (the GitHub port, the event log, the jobs).
//
// Feature: A stage as a required child issue
//   Scenario: a send that got no answer is found by its post key, and nothing is filed twice
//   Scenario: a judge stage, a repository that is not a job repository, and no body fail the stage for good
//   Scenario: a child closed with no job fails the stage; a failed job fails it; a finished job ends it with its verdict
//   Scenario: a compensation cancels the child's job and takes its label off; a child whose job finished keeps its label
import { describe, expect, it } from 'vitest';
import type { DomainEvent, Job, NewEvent } from '../../src/domain/types.ts';
import type { StageRun } from '../../src/domain/workflows.ts';
import { hasPostKey } from '../../src/domain/post-key.ts';
import { childStageRunner, type ChildIssueGitHub } from '../../src/workflows/index.ts';

const KEY = 'wf-0123456789abcdef0123456789abcdef';
const URL = 'https://github.test/octo/site/issues/5';

function world(o: { jobRepository?: boolean } = {}) {
  const events: DomainEvent[] = [];
  const issues: { number: number; url: string; body: string; labels: string[]; state: 'open' | 'closed'; stateReason?: string }[] = [];
  const calls: string[] = [];
  const cancelled: string[] = [];
  let job: Job | undefined;
  const api: ChildIssueGitHub = {
    file: async (_repo, i) => { calls.push('file'); const n = issues.length + 5; issues.push({ number: n, url: `https://github.test/octo/site/issues/${n}`, body: i.body, labels: i.labels ?? [], state: 'open' }); return { number: n, url: `https://github.test/octo/site/issues/${n}` }; },
    find: async (_repo, postKey) => { calls.push('find'); const i = issues.find((x) => hasPostKey(x.body, postKey)); return i && { number: i.number, url: i.url }; },
    read: async (_repo, n) => { calls.push('read'); const i = issues.find((x) => x.number === n)!; return { state: i.state, labels: i.labels, ...(i.stateReason ? { stateReason: i.stateReason } : {}) }; },
    unlabel: async (_repo, n, label) => { calls.push('unlabel'); const i = issues.find((x) => x.number === n)!; i.labels = i.labels.filter((l) => l !== label); },
  };
  const runner = childStageRunner({
    github: () => ({ api, login: 'owner', isJobRepository: o.jobRepository ?? true }),
    events: {
      append: (e: NewEvent) => { const d = { ...e, seq: events.length + 1, schemaVersion: 1, id: String(events.length), at: new Date().toISOString(), data: e.data ?? {} } as DomainEvent; events.push(d); return d; },
      between: (types) => events.filter((e) => types.includes(e.type)),
    },
    job: (key) => (key === job?.source?.key ? job : undefined),
    cancel: (id) => { cancelled.push(id); },
  });
  const run = (input: Record<string, unknown> = { repo: 'octo/site', title: 'Check pages', body: 'Check the pages.' }): StageRun => ({
    instance: { id: 's-1', key: 'admin/x', userId: 'admin', by: { person: 'admin', via: 'ui' }, createdAt: new Date(0).toISOString() },
    workflow: { name: 'site-check', version: 'v1' }, stage: { name: 'pages', runner: 'child-issue' }, key: KEY, input, signal: new AbortController().signal,
  });
  const setJob = (status: Job['status'], result?: Record<string, unknown>) => { job = { id: 'j-1', status, source: { name: 'github', key: URL }, ...(result ? { result } : {}) } as unknown as Job; };
  return { events, issues, calls, cancelled, runner, run, setJob };
}

describe('the child-issue stage runner (issue #3217 part 2)', () => {
  it('files the child once, labelled and assigned, its text ending with the stage key as post key', async () => {
    const w = world();
    expect(await w.runner.advance(w.run())).toMatchObject({ state: 'running' });
    expect(await w.runner.advance(w.run())).toMatchObject({ state: 'running' });
    expect(w.issues).toHaveLength(1);
    expect(w.issues[0]!.labels).toEqual(['hopper']);
    expect(hasPostKey(w.issues[0]!.body, KEY)).toBe(true);
    expect(w.events.map((e) => e.type)).toEqual(['workflow.child_sending', 'workflow.child_filed']);
  });

  it('a send that got no answer recorded is found on GitHub by its post key: nothing is filed twice', async () => {
    const w = world();
    await w.runner.advance(w.run());
    // A hopper stopped after GitHub filed it and before it recorded that.
    w.events.splice(w.events.findIndex((e) => e.type === 'workflow.child_filed'), 1);
    await w.runner.advance(w.run());
    expect(w.issues).toHaveLength(1);
    expect(w.calls.filter((c) => c === 'file')).toHaveLength(1);
    expect(w.events.at(-1)).toMatchObject({ type: 'workflow.child_filed', data: { number: 5, found: true } });
  });

  it('a judge stage, a repository that is not a job repository and no body fail the stage for good', async () => {
    const w = world();
    expect(await w.runner.advance(w.run({ repo: 'octo/site', body: 'Judge.', workers: {} }))).toMatchObject({ state: 'failed', error: expect.stringContaining('judge') });
    expect(await w.runner.advance(w.run({ repo: 'octo/site' }))).toMatchObject({ state: 'failed', error: expect.stringContaining('no body') });
    expect(await world({ jobRepository: false }).runner.advance(w.run())).toMatchObject({ state: 'failed', error: expect.stringContaining('not one of the job repositories') });
    expect(w.issues).toHaveLength(0);
  });

  it('ends with its job: closed with no job fails, a failed job fails, a finished job ends with its verdict', async () => {
    const w = world();
    await w.runner.advance(w.run());
    w.setJob('running');
    expect(await w.runner.advance(w.run())).toMatchObject({ state: 'running' });
    w.setJob('finished', { summary: 'done\nHOPPER_VERDICT accept fine' });
    expect(await w.runner.advance(w.run())).toEqual({ state: 'ended', result: expect.objectContaining({ repo: 'octo/site', number: 5, url: URL, jobId: 'j-1', verdict: 'accept', note: 'fine' }) });
    w.setJob('failed');
    expect(await w.runner.advance(w.run())).toMatchObject({ state: 'failed', error: expect.stringContaining('ended failed') });

    const c = world();
    await c.runner.advance(c.run());
    c.issues[0]!.state = 'closed';
    c.issues[0]!.stateReason = 'not_planned';
    expect(await c.runner.advance(c.run())).toMatchObject({ state: 'failed', error: expect.stringContaining('closed with no job (not_planned)') });
  });

  it('a compensation cancels the job that has not ended and takes the label off; a finished job keeps it', async () => {
    const w = world();
    await w.runner.advance(w.run());
    w.setJob('running');
    await w.runner.cancel!(w.run());
    expect(w.cancelled).toEqual(['j-1']);
    expect(w.issues[0]!.labels).toEqual([]);
    expect(w.events.at(-1)).toMatchObject({ type: 'workflow.child_released', data: { number: 5, jobId: 'j-1' } });

    const f = world();
    await f.runner.advance(f.run());
    f.setJob('finished');
    await f.runner.cancel!(f.run());
    expect(f.cancelled).toEqual([]);
    expect(f.issues[0]!.labels).toEqual(['hopper']);
  });
});
