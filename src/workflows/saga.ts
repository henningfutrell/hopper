// The `workflow` saga kind (issue #3178, design.md "Workflows: pipeline and judge-and-verify"): a workflow instance, step
// by step, on whichever hopper holds its saga. Its steps come from the definition it pinned at its begin (`stepsOf`), so
// a changed definition never moves an instance that runs. Each step asks the stage runners of its stages, with each
// stage's stage key: a stage not ended yet is looked at again later (`SagaStepWaiting`), and a step done is never done
// again, so a restart or another host goes on from the last stage that ended, and starts no stage twice.
import type { SagaDefinition, SagaStepContext, SagaStepDefinition } from '../sagas/coordinator.ts';
import { SagaStepGaveUp, SagaStepWaiting } from '../sagas/coordinator.ts';
import {
  judgeVerdictOf, outcomeOf, resultKey, stageKey, stepRefOf, workflowDataOf, workflowSteps, WORKFLOW_SAGA,
  type StageProgress, type StageResults, type StageRun, type WorkflowData, type WorkflowStage, type WorkflowStageRunner,
} from '../domain/workflows.ts';

/** How long before a stage still running is looked at again, when its runner names no time. */
export const STAGE_CHECK_MS = 60_000;
/** About a week of tries of a step whose stage runner fails, most of them five minutes apart, as the `job-run` saga's. */
export const WORKFLOW_STEP_ATTEMPTS = 2_100;

export interface WorkflowSagaOptions {
  /** The stage runner of that name for the instance's user, or undefined (not loaded, or none such). */
  runner(userId: string | undefined, name: string): WorkflowStageRunner | undefined;
}

const runOf = (c: SagaStepContext, d: WorkflowData, step: string, stage: WorkflowStage, input: Record<string, unknown>): StageRun => ({
  instance: { id: c.saga.id, key: c.saga.key, createdAt: c.saga.createdAt, ...(c.saga.userId !== undefined ? { userId: c.saga.userId } : {}), ...(d.by ? { by: d.by } : {}) },
  workflow: { name: d.workflow.name, version: d.workflow.version }, stage,
  key: stageKey(c.saga.id, step, stage.name), input: { ...stage.input, ...input }, signal: c.signal,
});

export function workflowSaga(o: WorkflowSagaOptions): SagaDefinition {
  const runnerFor = (c: SagaStepContext, stage: WorkflowStage): WorkflowStageRunner => {
    const r = o.runner(c.saga.userId, stage.runner);
    if (!r) throw new Error(`no stage runner ${stage.runner} for user ${c.saga.userId ?? '(none)'}`);
    return r;
  };
  /** Every stage advanced at once; their results when each ended, else a wait until the soonest look again. */
  const advanceAll = async (step: string, c: SagaStepContext, runs: { stage: WorkflowStage; run: StageRun }[]): Promise<StageResults> => {
    const progress: StageProgress[] = await Promise.all(runs.map((r) => runnerFor(c, r.stage).advance(r.run)));
    // A stage failed for good: no try again changes it, so the instance compensates at once (part 2).
    const failed = progress.flatMap((p, i) => (p.state === 'failed' ? [`stage ${runs[i]!.stage.name}: ${p.error}`] : []));
    if (failed.length > 0) throw new SagaStepGaveUp(failed.join('; '));
    const running = progress.filter((p) => p.state === 'running');
    if (running.length > 0) throw new SagaStepWaiting(Math.min(...running.map((p) => p.checkInMs ?? STAGE_CHECK_MS)), `${running.length} stage(s) still running`);
    return Object.fromEntries(runs.map((r, i) => [resultKey(step, r.stage.name), (progress[i] as { result: Record<string, unknown> }).result]));
  };

  const doStep = (step: string) => async (c: SagaStepContext): Promise<Record<string, unknown> | void> => {
    const d = workflowDataOf(c.saga);
    const def = d.workflow.definition, ref = stepRefOf(step), results = d.results ?? {};
    if (def.kind === 'pipeline') {
      if (ref.part !== 'stage') throw new Error(`no step ${step} in a pipeline`);
      const at = def.stages.findIndex((s) => s.name === ref.stage);
      const stage = def.stages[at]!, before = def.stages[at - 1];
      const previous = before ? results[resultKey(`stage:${before.name}`, before.name)] : undefined;
      const input = { ...d.input, ...(previous ? { previous } : {}) };
      return { results: { ...results, ...await advanceAll(step, c, [{ stage, run: runOf(c, d, step, stage, input) }]) } };
    }
    if (ref.part === 'stage') throw new Error(`no step ${step} in judge-and-verify`);
    // A round after the judge decided has nothing to do.
    if (d.outcome) return;
    if (ref.part === 'workers') {
      const input = { ...d.input, round: ref.round, ...(d.verdicts?.length ? { verdicts: d.verdicts } : {}) };
      return { results: { ...results, ...await advanceAll(step, c, def.workers.map((stage) => ({ stage, run: runOf(c, d, step, stage, input) }))) } };
    }
    const workers = Object.fromEntries(def.workers.map((w) => [w.name, results[resultKey(`round-${ref.round}:workers`, w.name)] ?? {}]));
    const run = runOf(c, d, step, def.judge, { ...d.input, round: ref.round, workers, ...(d.verdicts?.length ? { verdicts: d.verdicts } : {}) });
    const judged = await advanceAll(step, c, [{ stage: def.judge, run }]);
    const verdict = judgeVerdictOf(judged[resultKey(step, def.judge.name)]!, ref.round);
    const outcome = outcomeOf(verdict, def.maxRounds);
    return { results: { ...results, ...judged }, verdicts: [...(d.verdicts ?? []), verdict], ...(outcome ? { outcome } : {}) };
  };

  /** Each stage of the step is cancelled, newest first; a stage never started has nothing to undo. */
  const compensateStep = (step: string) => async (c: SagaStepContext): Promise<void> => {
    const d = workflowDataOf(c.saga), def = d.workflow.definition, ref = stepRefOf(step);
    const stages = ref.part === 'stage' && def.kind === 'pipeline' ? def.stages.filter((s) => s.name === ref.stage)
      : def.kind === 'judge-verify' ? (ref.part === 'workers' ? def.workers : ref.part === 'judge' ? [def.judge] : []) : [];
    for (const stage of [...stages].reverse()) await runnerFor(c, stage).cancel?.(runOf(c, d, step, stage, {}));
  };

  return {
    kind: WORKFLOW_SAGA,
    steps: [],
    stepsOf(data): readonly SagaStepDefinition[] {
      return workflowSteps(workflowDataOf({ data }).workflow.definition)
        .map((name) => ({ name, do: doStep(name), compensate: compensateStep(name), attempts: WORKFLOW_STEP_ATTEMPTS }));
    },
  };
}
