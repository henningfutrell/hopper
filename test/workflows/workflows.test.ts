// Workflows (issue #3178, design.md "Workflows: pipeline and judge-and-verify"): a pipeline runs its stages in order and
// goes on after a stop from the last stage that ended, on another host, with no stage started twice; judge-and-verify
// fans out, records the judge's verdict, and runs another round with new stage keys; an instance keeps the version it
// began with. The real database and saga coordinator; the stage runner is faked at its port.
import { afterEach, describe, expect, it } from 'vitest';
import type { InstanceStore } from '../../src/domain/ports.ts';
import type { StageRun, WorkflowStageRunner } from '../../src/domain/workflows.ts';
import { createSagaCoordinator, SagaStepWaiting, type SagaCoordinator } from '../../src/sagas/coordinator.ts';
import { openInstanceStore } from '../../src/store/index.ts';
import { beginWorkflow, createWorkflows, workflowInstance, workflowSaga } from '../../src/workflows/index.ts';
import { endLeases } from '../crash/harness.ts';
import { fixedClock, useTempStore } from '../store/helpers.ts';

const temp = useTempStore();
const quiet = { info: () => {}, warn: () => {} };

/** A stage runner: each key's work starts once (counted), and runs until the test ends it. */
function fakeRunner() {
  const starts = new Map<string, number>(), order: string[] = [], keys = new Map<string, Set<string>>(), cancelled: string[] = [];
  const results = new Map<string, Record<string, unknown>>(), inputs = new Map<string, Record<string, unknown>>();
  /** The result the next key of a stage that starts ends with at once. */
  const pending = new Map<string, Record<string, unknown>>();
  const runner: WorkflowStageRunner = {
    runner: 'job',
    async advance(r: StageRun) {
      if (!starts.has(r.key)) {
        order.push(r.stage.name);
        inputs.set(r.key, r.input);
        starts.set(r.key, 1);
        keys.set(r.stage.name, (keys.get(r.stage.name) ?? new Set()).add(r.key));
        const next = pending.get(r.stage.name);
        if (next) { pending.delete(r.stage.name); results.set(r.key, next); }
      }
      const end = results.get(r.key);
      return end ? { state: 'ended', result: end } : { state: 'running', checkInMs: 1_000 };
    },
    async cancel(r: StageRun) { if (starts.has(r.key)) cancelled.push(r.stage.name); },
  };
  return {
    runner, starts, order, keys, cancelled, inputs,
    /** The stage's work that runs ends with `result`; when none runs, the next that starts does, at once. */
    end: (stage: string, result: Record<string, unknown> = { ok: stage }) => {
      const open = [...keys.get(stage) ?? []].filter((k) => !results.has(k));
      if (open.length === 0) pending.set(stage, result);
      for (const k of open) results.set(k, result);
    },
  };
}

describe('workflows', () => {
  const opened: InstanceStore[] = [];
  const coordinators: SagaCoordinator[] = [];
  afterEach(async () => {
    await Promise.all(coordinators.splice(0).map((c) => c.stop()));
    for (const s of opened.splice(0)) s.close();
  });
  let ids = 0;
  const hopper = (url: string, owner: string, f: ReturnType<typeof fakeRunner>, clock: ReturnType<typeof fixedClock>) => {
    const store = openInstanceStore({ url, clock });
    opened.push(store);
    const def = workflowSaga({ runner: (_user, name) => (name === 'job' ? f.runner : undefined) });
    const c = createSagaCoordinator({ repo: store.sagas, definitions: [def], owner, clock, idGen: () => `saga-${++ids}`, logger: quiet, leaseMs: 60_000, renewMs: 1e9 });
    coordinators.push(c);
    return { store, c };
  };
  const later = (clock: ReturnType<typeof fixedClock>, ms = 1_000): void => clock.set(new Date(clock.now().getTime() + ms).toISOString());
  const pipeline = { kind: 'pipeline', name: 'ship', stages: [{ name: 'build', runner: 'job' }, { name: 'test', runner: 'job' }, { name: 'deploy', runner: 'job' }] };

  it('a pipeline runs its stages in order, each with the result of the one before', async () => {
    const url = temp.url(), f = fakeRunner(), clock = fixedClock();
    const { c, store } = hopper(url, 'host-a', f, clock);
    const s = beginWorkflow(c, { definition: pipeline, key: 'admin/ship-1', input: { ref: 'main' }, userId: 'admin' });
    await c.drive(s.id);
    expect(f.order).toEqual(['build']);
    f.end('build', { artifact: 'b-1' });
    later(clock);
    await c.drive(s.id);
    expect(f.order).toEqual(['build', 'test']);
    expect(f.inputs.get([...f.keys.get('test')!][0]!)).toEqual({ ref: 'main', previous: { artifact: 'b-1' } });
    f.end('test');
    f.end('deploy');
    later(clock);
    const end = await c.drive(s.id);
    expect(end?.state).toBe('done');
    expect(f.order).toEqual(['build', 'test', 'deploy']);
    for (const n of f.starts.values()) expect(n).toBe(1);
    expect(workflowInstance(store.sagas, s.id)).toMatchObject({ name: 'ship', kind: 'pipeline', state: 'done' });
  });

  it('a pipeline stopped mid-way goes on, on another host, from the last stage that ended: no stage started twice', async () => {
    const url = temp.url(), f = fakeRunner(), clock = fixedClock();
    const a = hopper(url, 'host-a', f, clock);
    const s = beginWorkflow(a.c, { definition: pipeline, key: 'admin/ship-2', userId: 'admin' });
    f.end('build');
    await a.c.drive(s.id);
    expect(f.order).toEqual(['build', 'test']);
    await a.c.stop();
    a.store.close();
    opened.splice(opened.indexOf(a.store), 1);

    const b = hopper(url, 'host-b', f, clock);
    endLeases(url);
    f.end('test');
    f.end('deploy');
    later(clock);
    await b.c.pass();
    expect(b.store.sagas.get(s.id)?.state).toBe('done');
    expect(f.order).toEqual(['build', 'test', 'deploy']);
    // Each stage has one key, started once, though the second host asked again for "test".
    for (const stage of ['build', 'test', 'deploy']) expect(f.keys.get(stage)?.size, stage).toBe(1);
    for (const n of f.starts.values()) expect(n).toBe(1);
  });

  it('an instance keeps the version it began with; a second begin with the same key answers it', async () => {
    const url = temp.url(), f = fakeRunner(), clock = fixedClock();
    const { c, store } = hopper(url, 'host-a', f, clock);
    const first = beginWorkflow(c, { definition: pipeline, key: 'admin/ship-3' });
    const changed = { ...pipeline, stages: pipeline.stages.slice(0, 1) };
    const again = beginWorkflow(c, { definition: changed, key: 'admin/ship-3' });
    expect(again.id).toBe(first.id);
    const view = workflowInstance(store.sagas, first.id)!;
    expect(view.version).toMatch(/^[0-9a-f]{16}$/);
    expect(view.steps.map((t) => t.name)).toEqual(['stage:build', 'stage:test', 'stage:deploy']);
    const other = beginWorkflow(c, { definition: changed, key: 'admin/ship-4' });
    expect(workflowInstance(store.sagas, other.id)!.version).not.toBe(view.version);
    expect(() => beginWorkflow(c, { definition: { kind: 'pipeline' }, key: 'x' })).toThrow('name must be');
  });

  it('judge-and-verify fans out, records each verdict, and runs another round with new stage keys', async () => {
    const url = temp.url(), f = fakeRunner(), clock = fixedClock();
    const { c, store } = hopper(url, 'host-a', f, clock);
    const definition = { kind: 'judge-verify', name: 'pick', workers: [{ name: 'a', runner: 'job' }, { name: 'b', runner: 'job' }], judge: { name: 'judge', runner: 'job' }, maxRounds: 3 };
    const s = beginWorkflow(c, { definition, key: 'admin/pick-1', userId: 'admin' });
    await c.drive(s.id);
    expect(f.order).toEqual(['a', 'b']);
    f.end('a', { answer: 1 });
    f.end('b', { answer: 2 });
    f.end('judge', { verdict: 'again', note: 'they differ' });
    later(clock);
    await c.drive(s.id);
    // Round 2's workers were asked again, with new keys and the verdict before.
    expect(f.order).toEqual(['a', 'b', 'judge', 'a', 'b']);
    expect(f.inputs.get([...f.keys.get('judge')!][0]!)).toMatchObject({ round: 1, workers: { a: { answer: 1 }, b: { answer: 2 } } });
    expect(f.inputs.get([...f.keys.get('a')!][1]!)).toMatchObject({ round: 2, verdicts: [{ round: 1, verdict: 'again' }] });
    f.end('a', { answer: 2 });
    f.end('b', { answer: 2 });
    f.end('judge', { verdict: 'accept' });
    later(clock);
    expect((await c.drive(s.id))?.state).toBe('done');
    const view = workflowInstance(store.sagas, s.id)!;
    expect(view.outcome).toBe('accepted');
    expect(view.verdicts.map((v) => v.verdict)).toEqual(['again', 'accept']);
    expect(view.verdicts[0]).toEqual({ round: 1, verdict: 'again', note: 'they differ' });
    for (const stage of ['a', 'b', 'judge']) expect(f.keys.get(stage)?.size, stage).toBe(2);
    for (const n of f.starts.values()) expect(n).toBe(1);
    // Round 3 started nothing: the judge had accepted.
    expect(f.order).toHaveLength(6);
  });

  it('a judge that rejects ends the instance rejected; one that asks again with no round left, rounds_exhausted', async () => {
    const url = temp.url(), f = fakeRunner(), clock = fixedClock();
    const { c, store } = hopper(url, 'host-a', f, clock);
    f.end('a');
    f.end('judge', { verdict: 'reject', note: 'wrong' });
    const one = beginWorkflow(c, { definition: { kind: 'judge-verify', name: 'r', workers: [{ name: 'a', runner: 'job' }], judge: { name: 'judge', runner: 'job' }, maxRounds: 2 }, key: 'k-reject' });
    expect((await c.drive(one.id))?.state).toBe('done');
    expect(workflowInstance(store.sagas, one.id)?.outcome).toBe('rejected');
    f.end('a');
    f.end('judge', { verdict: 'again' });
    const two = beginWorkflow(c, { definition: { kind: 'judge-verify', name: 'r', workers: [{ name: 'a', runner: 'job' }], judge: { name: 'judge', runner: 'job' }, maxRounds: 1 }, key: 'k-again' });
    expect((await c.drive(two.id))?.state).toBe('done');
    expect(workflowInstance(store.sagas, two.id)?.outcome).toBe('rounds_exhausted');
  });

  it('an abort cancels each stage that started, newest first', async () => {
    const url = temp.url(), f = fakeRunner(), clock = fixedClock();
    const { c } = hopper(url, 'host-a', f, clock);
    f.end('build');
    const s = beginWorkflow(c, { definition: pipeline, key: 'admin/ship-5' });
    await c.drive(s.id);
    expect(c.abort(s.id, 'a person stopped it')).toBe(true);
    expect((await c.drive(s.id))?.state).toBe('compensated');
    expect(f.cancelled).toEqual(['test', 'build']);
  });

  it('a step that waits is looked at again later, and its waits count no failed try', async () => {
    const url = temp.url(), clock = fixedClock();
    const store = openInstanceStore({ url, clock });
    opened.push(store);
    let looks = 0;
    const c = createSagaCoordinator({
      repo: store.sagas, owner: 'host-a', clock, idGen: () => `saga-${++ids}`, logger: quiet, leaseMs: 60_000, renewMs: 1e9,
      definitions: [{ kind: 'slow', steps: [{ name: 'wait', attempts: 1, async do() { if (++looks < 4) throw new SagaStepWaiting(5_000); } }] }],
    });
    coordinators.push(c);
    const s = c.begin('slow', 'k', {});
    const first = await c.drive(s.id);
    expect(first?.state).toBe('running');
    expect(first?.nextAt).toBe(new Date(clock.now().getTime() + 5_000).toISOString());
    expect(first?.steps[0]).toMatchObject({ attempts: 0 });
    expect(first?.steps[0]?.lastError).toBeUndefined();
    for (let i = 0; i < 3; i++) { later(clock, 5_000); await c.drive(s.id); }
    expect(store.sagas.get(s.id)?.state).toBe('done');
    expect(looks).toBe(4);
  });

  it('the end of a stage wakes its instance at once; an ended instance is listed apart (part 5)', async () => {
    const url = temp.url(), f = fakeRunner(), clock = fixedClock();
    const { c, store } = hopper(url, 'host-a', f, clock);
    const workflows = createWorkflows({ sagas: c, repo: store.sagas });
    const two = { ...pipeline, stages: pipeline.stages.slice(0, 2) };
    const s = beginWorkflow(c, { definition: two, key: 'admin/ship-5', userId: 'admin' });
    await c.drive(s.id);
    expect(f.order).toEqual(['build']);
    f.end('build');
    // Not due yet: the stage is looked at again only after a second on this clock.
    await c.drive(s.id);
    expect(f.order).toEqual(['build']);

    const key = [...f.keys.get('build')!][0]!;
    expect(workflows.stageEnded('someone-else', key)).toEqual([]);
    expect(workflows.stageEnded('admin', 'wf-00000000000000000000000000000000')).toEqual([]);
    expect(workflows.stageEnded('admin', key)).toEqual([s.id]);
    await c.drive(s.id);
    expect(f.order).toEqual(['build', 'test']);

    f.end('test');
    expect(workflows.stageEnded('admin', [...f.keys.get('test')!][0]!)).toEqual([s.id]);
    expect((await c.drive(s.id))?.state).toBe('done');
    // Woken again after it ended: nothing.
    expect(workflows.stageEnded('admin', key)).toEqual([]);
    expect(workflows.open('admin')).toEqual([]);
    expect(workflows.ended('admin').map((v) => v.id)).toEqual([s.id]);
    expect(workflows.ended('someone-else')).toEqual([]);
  });
});
