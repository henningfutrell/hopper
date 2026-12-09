// Issue #3318: a run the hopper starts for its own support work — a waiting room watcher run, a conductor turn — is a
// helper run. The Jobs page leaves it out: the job graph has no node of it, and its stages do not count it. Pure.
import { describe, expect, it } from 'vitest';
import { isHelperRun } from '../../src/domain/helper-runs.ts';
import { jobGraph, jobNodeId } from '../../src/domain/job-graph.ts';
import type { Job, JobStatus } from '../../src/domain/types.ts';

const at = '2026-12-01T00:00:00.000Z';
const job = (id: string, status: JobStatus, over: Partial<Job> = {}): Job => ({
  id, spec: { executor: 'test', payload: {}, goal: `goal ${id}` }, priority: 50, status, approved: true, attempts: 1,
  createdAt: at, updatedAt: at, ...over,
} as Job);
const direct = (id: string, labels: string[]): Job => job(id, 'finished', {
  source: { source: 'direct', kind: 'direct', key: `direct:${id}`, url: `http://hopper/direct/${id}`, title: `direct ${id}`, labels },
} as Partial<Job>);
const issue = (id: string, number: number): Job => job(id, 'running', {
  source: { source: 'github', kind: 'issue', key: `https://github.com/acme/app/issues/${number}`, url: `https://github.com/acme/app/issues/${number}`, repo: 'acme/app', number, title: `issue ${number}` },
});

const watcherRun = direct('watcher', ['direct:query', 'hopper:room-watcher']);
const conductorTurn = direct('turn', ['direct:query', 'hopper:conductor']);
const conductorWorker = direct('worker', ['hopper:conductor-worker']);
const personQuery = direct('query', ['direct:query']);
const personJob = direct('own', []);
const ordinary = issue('ordinary', 7);

describe('helper runs (issue #3318)', () => {
  it('a watcher run and a conductor turn are helper runs; a person\'s direct jobs, a conductor worker and an issue\'s job are not', () => {
    expect([watcherRun, conductorTurn].map(isHelperRun)).toEqual([true, true]);
    expect([conductorWorker, personQuery, personJob, ordinary].map(isHelperRun)).toEqual([false, false, false, false]);
  });

  it('only the ordinary job is a Jobs page row, and the stages count only it', () => {
    const g = jobGraph({ jobs: [watcherRun, conductorTurn, ordinary] });
    expect(g.nodes.filter((n) => n.kind === 'job').map((n) => n.id)).toEqual([jobNodeId('ordinary')]);
    expect(g.stages).toEqual({ running: 1 });
  });

  it('keeps a person\'s direct jobs and a conductor worker, and drops the open question of a helper run', () => {
    const g = jobGraph({
      jobs: [watcherRun, conductorWorker, personQuery, personJob],
      questions: [{ id: 'q', jobId: 'watcher', text: 'which?', since: at }],
    });
    expect(g.nodes.map((n) => n.id).sort()).toEqual(['own', 'query', 'worker'].map(jobNodeId).sort());
  });
});
