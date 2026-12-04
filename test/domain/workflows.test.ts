// Workflow definitions (issue #3178, design.md "Workflows: pipeline and judge-and-verify"): what a definition may hold,
// its version, the saga steps of an instance, its stage keys and the judge's verdict.
import { describe, expect, it } from 'vitest';
import { newSaga } from '../../src/domain/sagas.ts';
import { checkWorkflowDefinition, judgeVerdictOf, outcomeOf, pinOf, stageKey, waitingStageKeys, WORKFLOW_SAGA, stepRefOf, workflowSteps, workflowVersion } from '../../src/domain/workflows.ts';

const pipeline = { kind: 'pipeline', name: 'ship', stages: [{ name: 'build', runner: 'job' }, { name: 'deploy', runner: 'job', input: { env: 'test' } }] };
const judge = { kind: 'judge-verify', name: 'pick', workers: [{ name: 'a', runner: 'job' }, { name: 'b', runner: 'job' }], judge: { name: 'judge', runner: 'job' }, maxRounds: 2 };

describe('workflow definitions', () => {
  it('checks a pipeline and a judge-and-verify, with three rounds when none is named', () => {
    expect(checkWorkflowDefinition(pipeline)).toEqual(pipeline);
    expect(checkWorkflowDefinition({ ...judge, maxRounds: undefined })).toMatchObject({ kind: 'judge-verify', maxRounds: 3 });
  });

  it('refuses what is not a definition, and says why', () => {
    expect(() => checkWorkflowDefinition({ ...pipeline, kind: 'fan-out' })).toThrow('kind must be pipeline or judge-verify');
    expect(() => checkWorkflowDefinition({ ...pipeline, stages: [] })).toThrow('a pipeline has 1 to 20 stages');
    expect(() => checkWorkflowDefinition({ ...pipeline, name: 'Ship It' })).toThrow('name must be');
    expect(() => checkWorkflowDefinition({ ...pipeline, stages: [{ name: 'x', runner: 'job' }, { name: 'x', runner: 'job' }] })).toThrow('two stages are named x');
    expect(() => checkWorkflowDefinition({ ...judge, judge: { name: 'a', runner: 'job' } })).toThrow('two stages are named a');
    expect(() => checkWorkflowDefinition({ ...judge, maxRounds: 6 })).toThrow('maxRounds is 1 to 5');
    expect(() => checkWorkflowDefinition({ ...pipeline, stages: [{ name: 'x' }] })).toThrow('stage 1: runner must name a stage runner');
  });

  it('a version is the same whatever the order of the keys, and changes with the definition', () => {
    const v = workflowVersion(checkWorkflowDefinition(pipeline));
    expect(v).toMatch(/^[0-9a-f]{16}$/);
    const reordered = { stages: pipeline.stages.map((s) => ({ ...('input' in s ? { input: s.input } : {}), runner: s.runner, name: s.name })), name: 'ship', kind: 'pipeline' };
    expect(workflowVersion(checkWorkflowDefinition(reordered))).toBe(v);
    const changed = { ...pipeline, stages: [...pipeline.stages, { name: 'verify', runner: 'job' }] };
    expect(workflowVersion(checkWorkflowDefinition(changed))).not.toBe(v);
  });

  it('a pipeline has a step per stage; judge-and-verify two per round', () => {
    expect(workflowSteps(checkWorkflowDefinition(pipeline))).toEqual(['stage:build', 'stage:deploy']);
    expect(workflowSteps(checkWorkflowDefinition(judge))).toEqual(['round-1:workers', 'round-1:judge', 'round-2:workers', 'round-2:judge']);
    expect(stepRefOf('round-2:judge')).toEqual({ part: 'judge', round: 2 });
    expect(stepRefOf('stage:build')).toEqual({ part: 'stage', stage: 'build' });
  });

  it('a stage key is a fan-out key, the same each time, and differs by instance, step and stage', () => {
    const k = stageKey('saga-1', 'round-1:workers', 'a');
    expect(k).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(stageKey('saga-1', 'round-1:workers', 'a')).toBe(k);
    expect(new Set([k, stageKey('saga-2', 'round-1:workers', 'a'), stageKey('saga-1', 'round-2:workers', 'a'), stageKey('saga-1', 'round-1:workers', 'b')]).size).toBe(4);
  });

  it('reads the judge verdict, and its outcome by round', () => {
    expect(judgeVerdictOf({ verdict: 'again', note: 'b is wrong' }, 1)).toEqual({ round: 1, verdict: 'again', note: 'b is wrong' });
    expect(() => judgeVerdictOf({ verdict: 'maybe' }, 1)).toThrow('the judge stage gave no verdict');
    expect(outcomeOf({ round: 1, verdict: 'accept' }, 3)).toBe('accepted');
    expect(outcomeOf({ round: 1, verdict: 'reject' }, 3)).toBe('rejected');
    expect(outcomeOf({ round: 1, verdict: 'again' }, 3)).toBeUndefined();
    expect(outcomeOf({ round: 3, verdict: 'again' }, 3)).toBe('rounds_exhausted');
  });

  it('names the stage keys an instance waits on: the stages of its first step not done (part 5)', () => {
    const saga = (d: unknown, done: number) => {
      const def = checkWorkflowDefinition(d);
      const s = newSaga({ id: 'saga-1', kind: WORKFLOW_SAGA, key: 'k', steps: workflowSteps(def), data: { workflow: pinOf(def), input: {} }, at: '2026-12-03T00:00:00.000Z' });
      return { ...s, steps: s.steps.map((t, i) => (i < done ? { ...t, state: 'done' as const } : t)) };
    };
    expect(waitingStageKeys(saga(pipeline, 0))).toEqual([stageKey('saga-1', 'stage:build', 'build')]);
    expect(waitingStageKeys(saga(pipeline, 1))).toEqual([stageKey('saga-1', 'stage:deploy', 'deploy')]);
    expect(waitingStageKeys(saga(pipeline, 2))).toEqual([]);
    expect(waitingStageKeys(saga(judge, 0))).toEqual([stageKey('saga-1', 'round-1:workers', 'a'), stageKey('saga-1', 'round-1:workers', 'b')]);
    expect(waitingStageKeys(saga(judge, 1))).toEqual([stageKey('saga-1', 'round-1:judge', 'judge')]);
    // An instance that compensates or ended waits on no stage.
    expect(waitingStageKeys({ ...saga(pipeline, 0), state: 'compensating' })).toEqual([]);
  });
});
