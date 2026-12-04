// Workflows (issue #3178, design.md "Workflows: pipeline and judge-and-verify"): a workflow instance begun as a
// `workflow` saga that pins its definition and version, and read back as a person sees it. The saga, its lease, its
// tries and its compensation are the saga coordinator's (src/sagas/); the stages are the stage runners'.
import type { ActingPerson } from '../domain/failures.ts';
import type { Saga, SagaRepository } from '../domain/sagas.ts';
import { checkWorkflowDefinition, pinOf, workflowView, WORKFLOW_SAGA, type WorkflowData, type WorkflowInstanceView } from '../domain/workflows.ts';
import type { SagaCoordinator } from '../sagas/coordinator.ts';

export { jobStageRunner, JOB_STAGE_RUNNER, VERDICT_LINE, type JobStageRunnerOptions } from './job-runner.ts';
export { workflowSaga, STAGE_CHECK_MS, WORKFLOW_STEP_ATTEMPTS, type WorkflowSagaOptions } from './saga.ts';

/**
 * Begins a workflow instance of `definition` under `key` (one instance per key: a second begin answers the first, with
 * the version it pinned then). Throws when the definition is not one.
 */
export function beginWorkflow(sagas: Pick<SagaCoordinator, 'begin'>, o: { definition: unknown; key: string; input?: Record<string, unknown>; userId?: string; by?: ActingPerson }): Saga {
  const definition = checkWorkflowDefinition(o.definition);
  const data: WorkflowData = { workflow: pinOf(definition), input: o.input ?? {}, ...(o.by ? { by: o.by } : {}) };
  return sagas.begin(WORKFLOW_SAGA, o.key, data as unknown as Record<string, unknown>, o.userId !== undefined ? { userId: o.userId } : {});
}

/** The workflow instance of saga `id`, as a person sees it, or undefined when it is no workflow instance. */
export function workflowInstance(repo: Pick<SagaRepository, 'get'>, id: string): WorkflowInstanceView | undefined {
  const s = repo.get(id);
  return s?.kind === WORKFLOW_SAGA ? workflowView(s) : undefined;
}
