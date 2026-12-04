// Workflows (issue #3178, design.md "Workflows: pipeline and judge-and-verify"): hopper-owned, versioned kinds of work
// of several jobs or steps, run on the saga substrate (src/domain/sagas.ts) — never a second queue beside it. A
// **workflow definition** names its kind, its stages and the **stage runner** of each; its **workflow version** is the
// hash of its canonical JSON, so a changed definition is a new version. A **workflow instance** is one saga of kind
// `workflow`: its data pins the definition and version it began with, so a later change of the definition never moves
// an instance that runs. Each **workflow stage** has a **stage key** that is the same on every try, host and restart: its
// stage runner starts the stage's work once per key. Pure: the `workflow` saga kind (src/workflows/) runs it.
import { createHash } from 'node:crypto';
import type { ActingPerson } from './failures.ts';
import type { Saga, SagaStepState, SagaState } from './sagas.ts';

/** The saga kind of a workflow instance. */
export const WORKFLOW_SAGA = 'workflow';

/**
 * The user's workflow setting (part 3): no instance begins through a route while `enabled` is off, as it is when never
 * set. Part 4: `sessionSend`, whether a job or a person may send a session message (session_send); `sessionWake`,
 * whether a send may wake a parked target or one on its own wait. Each off when never set.
 */
export interface WorkflowSettings { enabled: boolean; sessionSend: boolean; sessionWake: boolean }
export const NO_WORKFLOWS: WorkflowSettings = { enabled: false, sessionSend: false, sessionWake: false };

/** One stage of a workflow: its name, the stage runner that does it, and that runner's input. */
export interface WorkflowStage { name: string; runner: string; input?: Record<string, unknown> }

/** **Pipeline**: its stages, in order; each starts only when the one before it ended, with that one's result. */
export interface PipelineDefinition { kind: 'pipeline'; name: string; stages: WorkflowStage[] }

/**
 * **Judge-and-verify**: each round, every worker stage at once, then the judge stage with their results, whose **judge
 * verdict** accepts, rejects, or asks for another round, at most `maxRounds`.
 */
export interface JudgeVerifyDefinition { kind: 'judge-verify'; name: string; workers: WorkflowStage[]; judge: WorkflowStage; maxRounds: number }

export type WorkflowDefinition = PipelineDefinition | JudgeVerifyDefinition;
export type WorkflowKind = WorkflowDefinition['kind'];

/** What a workflow instance pins in its saga's data: the definition and version it began with. */
export interface WorkflowPin { name: string; version: string; definition: WorkflowDefinition }

/**
 * A **saved workflow definition** (part 6): one workflow version of a named definition, kept in the user's store, so a
 * person begins an instance by its name. Each change of the definition is a new version, kept beside the ones before;
 * the newest is the one a begin by name gets. `versions`, in a list of names only: how many versions of it are kept.
 */
export interface SavedWorkflowDefinition { name: string; kind: WorkflowKind; version: string; definition: WorkflowDefinition; savedAt: string; by: string; versions?: number }

/** The most names of saved definitions a user keeps, and the most versions of one name (the oldest goes). */
export const SAVED_MOST_NAMES = 100, SAVED_MOST_VERSIONS = 20;

/** The saved workflow definitions of one user (a port; src/store/workflow-definitions.ts). */
export interface WorkflowDefinitionRepository {
  /** Keeps `d` as a version of its name, newest now; a version already kept is only made newest again (`replayed`). */
  save(d: WorkflowDefinition, by: string): { saved: SavedWorkflowDefinition; replayed: boolean };
  /** The newest version of each name, by name, with how many versions each keeps. */
  list(): SavedWorkflowDefinition[];
  /** Every version of `name`, newest first; empty when none. */
  versions(name: string): SavedWorkflowDefinition[];
  /** Version `version` of `name`, or its newest when no version is named. */
  get(name: string, version?: string): SavedWorkflowDefinition | undefined;
  /** Removes every version of `name`; how many it removed. */
  remove(name: string): number;
}

/** What a judge stage's result must hold: `accept`, `reject`, or `again` (another round), and an optional note. */
export interface JudgeVerdict { round: number; verdict: 'accept' | 'reject' | 'again'; note?: string }

/** How a judge-and-verify instance ended: its judge accepted or rejected, or asked again with no round left. */
export type WorkflowOutcome = 'accepted' | 'rejected' | 'rounds_exhausted';

export const PIPELINE_MOST_STAGES = 20, JUDGE_MOST_WORKERS = 10, JUDGE_MOST_ROUNDS = 5, JUDGE_DEFAULT_ROUNDS = 3;
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const NOTE_MOST = 2_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function stageOf(v: unknown, where: string): WorkflowStage {
  if (!isRecord(v)) throw new Error(`${where} is not an object`);
  if (typeof v.name !== 'string' || !NAME.test(v.name)) throw new Error(`${where}: name must be lower-case letters, digits and -, at most 40`);
  if (typeof v.runner !== 'string' || !NAME.test(v.runner)) throw new Error(`${where}: runner must name a stage runner`);
  if (v.input !== undefined && !isRecord(v.input)) throw new Error(`${where}: input must be an object`);
  return { name: v.name, runner: v.runner, ...(v.input !== undefined ? { input: v.input } : {}) };
}

function distinct(stages: readonly WorkflowStage[], where: string): void {
  const seen = new Set<string>();
  for (const s of stages) {
    if (seen.has(s.name)) throw new Error(`${where}: two stages are named ${s.name}`);
    seen.add(s.name);
  }
}

/** The definition `v` names, checked; throws why it is not one. */
export function checkWorkflowDefinition(v: unknown): WorkflowDefinition {
  if (!isRecord(v)) throw new Error('a workflow definition is an object');
  if (typeof v.name !== 'string' || !NAME.test(v.name)) throw new Error('name must be lower-case letters, digits and -, at most 40');
  if (v.kind === 'pipeline') {
    if (!Array.isArray(v.stages) || v.stages.length === 0 || v.stages.length > PIPELINE_MOST_STAGES) throw new Error(`a pipeline has 1 to ${PIPELINE_MOST_STAGES} stages`);
    const stages = v.stages.map((s, i) => stageOf(s, `stage ${i + 1}`));
    distinct(stages, 'pipeline');
    return { kind: 'pipeline', name: v.name, stages };
  }
  if (v.kind === 'judge-verify') {
    if (!Array.isArray(v.workers) || v.workers.length === 0 || v.workers.length > JUDGE_MOST_WORKERS) throw new Error(`judge-and-verify has 1 to ${JUDGE_MOST_WORKERS} workers`);
    const workers = v.workers.map((s, i) => stageOf(s, `worker ${i + 1}`));
    const judge = stageOf(v.judge, 'judge');
    distinct([...workers, judge], 'judge-and-verify');
    const maxRounds = v.maxRounds === undefined ? JUDGE_DEFAULT_ROUNDS : v.maxRounds;
    if (typeof maxRounds !== 'number' || !Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > JUDGE_MOST_ROUNDS) throw new Error(`maxRounds is 1 to ${JUDGE_MOST_ROUNDS}`);
    return { kind: 'judge-verify', name: v.name, workers, judge, maxRounds };
  }
  throw new Error('kind must be pipeline or judge-verify');
}

/** JSON with each object's keys sorted: the same definition gives the same text, whatever order its keys came in. */
const canonical = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isRecord(v)) return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
};

/** The workflow version of a definition: the first 16 hex digits of the SHA-256 of its canonical JSON. */
export const workflowVersion = (d: WorkflowDefinition): string => createHash('sha256').update(canonical(d)).digest('hex').slice(0, 16);

export const pinOf = (d: WorkflowDefinition): WorkflowPin => ({ name: d.name, version: workflowVersion(d), definition: d });

/** The saga steps of an instance of `d`, in order: a pipeline's stages; two per round of a judge-and-verify. */
export function workflowSteps(d: WorkflowDefinition): string[] {
  if (d.kind === 'pipeline') return d.stages.map((s) => `stage:${s.name}`);
  return Array.from({ length: d.maxRounds }, (_, i) => [`round-${i + 1}:workers`, `round-${i + 1}:judge`]).flat();
}

/** A saga step of a workflow instance, read: a pipeline's stage, or a round's workers or judge. */
export type WorkflowStepRef = { part: 'stage'; stage: string } | { part: 'workers' | 'judge'; round: number };

export function stepRefOf(step: string): WorkflowStepRef {
  const stage = /^stage:(.+)$/.exec(step);
  if (stage) return { part: 'stage', stage: stage[1]! };
  const round = /^round-(\d+):(workers|judge)$/.exec(step);
  if (round) return { part: round[2] as 'workers' | 'judge', round: Number(round[1]) };
  throw new Error(`no workflow step ${step}`);
}

/**
 * The stage key of `stage` in saga step `step` of instance `sagaId`: the same at every try, on every host, so its stage
 * runner does the stage's work once. A fan-out key's form (#1909): 35 letters, digits and `-`.
 */
export const stageKey = (sagaId: string, step: string, stage: string): string =>
  `wf-${createHash('sha256').update(`${sagaId}/${step}/${stage}`).digest('hex').slice(0, 32)}`;

/**
 * The stage keys a running instance waits on (part 5): the stages of its first step not done. The end of the work under
 * one of them wakes the instance at once, instead of at the stage's next look.
 */
export function waitingStageKeys(s: Saga): string[] {
  if (s.state !== 'running') return [];
  const step = s.steps.find((t) => t.state === 'pending');
  if (!step) return [];
  const def = workflowDataOf(s).workflow.definition, ref = stepRefOf(step.name);
  const stages = ref.part === 'stage' ? [ref.stage] : def.kind !== 'judge-verify' ? [] : ref.part === 'workers' ? def.workers.map((w) => w.name) : [def.judge.name];
  return stages.map((stage) => stageKey(s.id, step.name, stage));
}

/** The judge verdict a judge stage's result holds, for round `round`; throws when it holds none. */
export function judgeVerdictOf(result: Record<string, unknown>, round: number): JudgeVerdict {
  const v = result.verdict;
  if (v !== 'accept' && v !== 'reject' && v !== 'again') throw new Error('the judge stage gave no verdict: accept, reject or again');
  const note = typeof result.note === 'string' && result.note !== '' ? result.note.slice(0, NOTE_MOST) : undefined;
  return { round, verdict: v, ...(note !== undefined ? { note } : {}) };
}

/** The outcome a verdict gives in round `round` of `maxRounds`, or undefined when another round runs. */
export function outcomeOf(v: JudgeVerdict, maxRounds: number): WorkflowOutcome | undefined {
  if (v.verdict === 'accept') return 'accepted';
  if (v.verdict === 'reject') return 'rejected';
  return v.round >= maxRounds ? 'rounds_exhausted' : undefined;
}

/** The stage results an instance keeps, by `<saga step>/<stage>`. */
export type StageResults = Record<string, Record<string, unknown>>;
export const resultKey = (step: string, stage: string): string => `${step}/${stage}`;

/** What a workflow instance keeps in its saga's data. */
export interface WorkflowData {
  workflow: WorkflowPin;
  /** The begin's input: what its first stage gets. */
  input: Record<string, unknown>;
  /** The person who began it, and the way (part 2): a stage that makes a job submits it as theirs. Absent: none named. */
  by?: ActingPerson;
  results?: StageResults;
  verdicts?: JudgeVerdict[];
  outcome?: WorkflowOutcome;
}

/** The instance's data, read from its saga. */
export function workflowDataOf(s: Pick<Saga, 'data'>): WorkflowData {
  const pin = s.data.workflow;
  if (!isRecord(pin) || typeof pin.version !== 'string') throw new Error('the saga holds no workflow pin');
  return s.data as unknown as WorkflowData;
}

/** A workflow instance as a person sees it: which workflow and version it pinned, where it stands, its verdicts. */
export interface WorkflowInstanceView {
  id: string; key: string; userId?: string;
  name: string; kind: WorkflowKind; version: string;
  state: SagaState; outcome?: WorkflowOutcome; error?: string;
  steps: { name: string; state: SagaStepState }[];
  verdicts: JudgeVerdict[];
  createdAt: string; endedAt?: string;
}

export function workflowView(s: Saga): WorkflowInstanceView {
  const d = workflowDataOf(s);
  return {
    id: s.id, key: s.key, ...(s.userId !== undefined ? { userId: s.userId } : {}),
    name: d.workflow.name, kind: d.workflow.definition.kind, version: d.workflow.version,
    state: s.state, ...(d.outcome ? { outcome: d.outcome } : {}), ...(s.error ? { error: s.error } : {}),
    steps: s.steps.map((t) => ({ name: t.name, state: t.state })), verdicts: d.verdicts ?? [],
    createdAt: s.createdAt, ...(s.endedAt ? { endedAt: s.endedAt } : {}),
  };
}

/**
 * Where a stage's work stands, as its stage runner says: still running (look again after `checkInMs`), ended with a
 * result, or failed for good (part 2: the job of a stage that failed), which no try again changes, so the instance compensates.
 */
export type StageProgress = { state: 'running'; checkInMs?: number } | { state: 'ended'; result: Record<string, unknown> } | { state: 'failed'; error: string };

/** What a stage runner is asked about one stage of one instance. */
export interface StageRun {
  /** `createdAt`: when the instance began (a runner's records of a stage are no older). */
  instance: { id: string; key: string; userId?: string; by?: ActingPerson; createdAt?: string };
  workflow: { name: string; version: string };
  stage: WorkflowStage;
  /** The stage key: the runner starts the stage's work once per key, and answers for it after. */
  key: string;
  /** The stage's own input, then what the workflow gives it: the begin's input, the previous stage's or the workers' results. */
  input: Record<string, unknown>;
  signal: AbortSignal;
}

/**
 * A **stage runner** (a port): the kind of work a workflow stage is — a job, a required child issue, a box step. A plugin
 * point: each module that can do a stage registers its runner by name. `advance` starts the stage's work the first time
 * it is asked for a key, and answers where that work stands each time after; `cancel`, when there is one, undoes it on a
 * compensation, idempotent too.
 */
export interface WorkflowStageRunner {
  runner: string;
  advance(r: StageRun): Promise<StageProgress>;
  cancel?(r: StageRun): Promise<void>;
}
