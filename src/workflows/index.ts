// Workflows (issue #3178, design.md "Workflows: pipeline and judge-and-verify"): a workflow instance begun as a
// `workflow` saga that pins its definition and version, and read back as a person sees it. The saga, its lease, its
// tries and its compensation are the saga coordinator's (src/sagas/); the stages are the stage runners'.
import type { ActingPerson } from '../domain/failures.ts';
import type { Saga, SagaRepository } from '../domain/sagas.ts';
import { checkWorkflowDefinition, pinOf, waitingStageKeys, workflowView, WORKFLOW_SAGA, type WorkflowData, type WorkflowInstanceView } from '../domain/workflows.ts';
import type { SagaCoordinator } from '../sagas/coordinator.ts';

export { jobStageRunner, JOB_STAGE_RUNNER, VERDICT_LINE, type JobStageRunnerOptions } from './job-runner.ts';
export { childStageRunner, CHILD_STAGE_RUNNER, CARD_CHECK_MS, childNote, type ChildStageRunnerOptions } from './child-runner.ts';
export type { ChildIssueGitHub, ChildIssueRead } from '../github-proxy/child-issues.ts';
export { sessionStageRunner, SESSION_STAGE_RUNNER, type SessionStageRunnerOptions, type StageSent } from './session-runner.ts';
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

/** The most ended instances a list answers (part 5). */
export const ENDED_MOST = 50;

/** The workflow instances (part 3): begin one, read one, list a user's that have not ended, abort one. */
export interface Workflows {
  begin(o: Parameters<typeof beginWorkflow>[1]): Saga;
  instance(id: string): WorkflowInstanceView | undefined;
  /** The user's instances not ended, oldest first. */
  open(userId: string): WorkflowInstanceView[];
  /** Asks the saga coordinator to abort the instance: each stage that started is cancelled. Whether it was asked. */
  abort(id: string, reason: string): boolean;
  /** The user's ended instances, newest first, at most ENDED_MOST (part 5). */
  ended(userId: string): WorkflowInstanceView[];
  /**
   * The work under stage key `key` of the user's ended (part 5): each instance of theirs that waits on that stage is
   * driven at once, not at the stage's next look. The ids of the instances woken.
   */
  stageEnded(userId: string, key: string): string[];
}

export function createWorkflows(o: { sagas: Pick<SagaCoordinator, 'begin' | 'abort' | 'wake'>; repo: Pick<SagaRepository, 'get' | 'open' | 'ended'> }): Workflows {
  const openOf = (userId: string): Saga[] => o.repo.open().filter((s) => s.kind === WORKFLOW_SAGA && s.userId === userId);
  return {
    begin: (b) => beginWorkflow(o.sagas, b),
    instance: (id) => workflowInstance(o.repo, id),
    open: (userId) => openOf(userId).map(workflowView),
    abort: (id, reason) => o.repo.get(id)?.kind === WORKFLOW_SAGA && o.sagas.abort(id, reason),
    ended: (userId) => o.repo.ended(WORKFLOW_SAGA, userId, ENDED_MOST).map(workflowView),
    // Only a stage key (`wf-`) can name a stage: any other direct job's end reads no saga.
    stageEnded: (userId, key) => (!key.startsWith('wf-') ? [] : openOf(userId)).filter((s) => waitingStageKeys(s).includes(key) && o.sagas.wake(s.id)).map((s) => s.id),
  };
}
