// Issue #3362: a helper run — a waiting room watcher run, a conductor turn — is no job. The Finished count, Ended per hour,
// the lane timeline and lane reliability leave it out, read from what is stored: no stored job or event is rewritten. The
// UI keeps the rule's labels itself (it imports nothing of src/ at runtime); this test keeps them in step. Pure.
import { describe, expect, it } from 'vitest';
import { helperRunIds, HELPER_RUN_LABELS } from '../../src/domain/helper-runs.ts';
import type { DomainEvent, EventType, Job } from '../../src/domain/types.ts';
import { measure, runsFrom } from '../../src/reliability/measure.ts';
import { jobBoard, kpis } from '../../ui/src/model/board.ts';
import { HELPER_RUN_LABELS as UI_HELPER_RUN_LABELS, isHelperRun } from '../../ui/src/model/helper-runs.ts';
import { laneSpans, throughput } from '../../ui/src/model/history.ts';

const T0 = Date.parse('2026-12-14T12:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const LANE = 'm/lane-1';
const job = (id: string, labels: string[] | undefined, end: number): Job => ({
  id, spec: { executor: 'test', payload: {} }, priority: 50, status: 'finished', approved: true, attempts: 1,
  createdAt: at(end - 5), updatedAt: at(end), startedAt: at(end - 3), finishedAt: at(end), laneId: LANE,
  ...(labels ? { source: { source: 'direct', kind: 'direct', key: `direct:${id}`, url: `http://hopper/direct/${id}`, title: id, labels } } : {}),
} as Job);

const watcherA = job('watcher-a', ['direct:query', 'hopper:room-watcher'], -50);
const watcherB = job('watcher-b', ['direct:query', 'hopper:room-watcher'], -40);
const turn = job('turn', ['direct:query', 'hopper:conductor'], -30);
const ordinary = job('ordinary', undefined, -20);
const query = job('query', ['direct:query'], -10);
const worker = job('worker', ['hopper:conductor-worker'], -5);
const all = [watcherA, watcherB, turn, ordinary, query, worker];
const real = ['ordinary', 'query', 'worker'];

let seq = 0;
const ev = (type: EventType, j: Job, min: number, laneId?: string): DomainEvent =>
  ({ seq: ++seq, schemaVersion: 1, id: String(seq), type, at: at(min), jobId: j.id, data: {}, ...(laneId ? { laneId, machineId: 'm' } : {}) });
// Each job claimed, started and finished on the one lane; the helper runs fail there with a lane fault.
const events = all.flatMap((j) => {
  const end = Date.parse(j.finishedAt!) / 60_000 - T0 / 60_000;
  const helper = j.source?.labels?.some((l) => l.startsWith('hopper:room') || l === 'hopper:conductor');
  return [ev('job.claimed', j, end - 4, LANE), ev('job.started', j, end - 3, LANE),
    helper ? { ...ev('job.failed', j, end, LANE), data: { error: 'pane lost' } } : ev('job.finished', j, end, LANE)];
});

describe('helper runs are no jobs (issue #3362)', () => {
  it('the UI marks the same labels as the hopper\'s rule', () => {
    expect([...UI_HELPER_RUN_LABELS].sort()).toEqual([...HELPER_RUN_LABELS].sort());
    expect(all.filter(isHelperRun).map((j) => j.id)).toEqual(['watcher-a', 'watcher-b', 'turn']);
  });

  it('the Finished count and the Ended list hold only the real jobs', () => {
    const board = jobBoard(all, []);
    expect(board.ended.map((j) => j.id).sort()).toEqual([...real].sort());
    expect(kpis(board, [], null).finished).toBe(3);
  });

  it('Ended per hour counts only the real jobs, even when given every ended job', () => {
    const buckets = throughput(all, T0, 60 * 60_000, 2);
    expect(buckets.reduce((s, b) => s + b.finished + b.failed + b.cancelled, 0)).toBe(3);
  });

  it('the lane timeline has a span of each real job only', () => {
    const spans = laneSpans(events, T0 - 2 * 60 * 60_000, new Map(all.map((j) => [j.id, j])));
    expect(spans.map((s) => s.jobId)).toEqual(real);
  });

  it('lane reliability counts only the real jobs\' runs: the helper runs\' lane faults do not count', () => {
    const helpers = helperRunIds(all);
    const [lane] = measure(runsFrom(events, (id) => helpers.has(id)), { at: at(0), windowDays: 7 });
    expect(lane).toMatchObject({ laneId: LANE, runs: 3, finished: 3, failed: 0, laneFaults: 0, successRate: 1, score: 1 });
    const [withHelpers] = measure(runsFrom(events), { at: at(0), windowDays: 7 });
    expect(withHelpers).toMatchObject({ runs: 6, laneFaults: 3 });
  });
});
