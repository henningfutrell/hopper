// Payload (`data`) schema per event type, plus the envelope. Strict: an undeclared key fails,
// so a field an emitter adds without declaring it breaks the conformance test.
// Additive (optional) field → same version; removed/renamed/retyped → bump
// EVENT_SCHEMA_VERSIONS in src/domain/types.ts and move the old schema to legacy.ts (its
// docs/schemas file stays, re-exported from there).
import { z } from 'zod';
import { CONFIDENCES, CONNECTED_ACCOUNT_PROVIDERS, EVENT_DECISION_POINTS, MINOR_DECISION_MODES, RISK_CATEGORIES, NOT_APPLIED, EVENT_SCHEMA_VERSIONS, EVENT_TYPES, FAILURE_CLASSES, FAILURE_DECISIONS, GATE_AT, HANDOFF_ENDS, HANDOFF_REASONS, HANDOFF_RESOLUTIONS, WORK_ITEM_STATES, LOGIN_KINDS, PRIORITY_LANE_IDLE, QUEUE_GATE_MODES, RADIUS_LEVELS, OPERATIONS, ASSET_KINDS, REVIEW_DECISIONS, REVIEW_SECTIONS, REVIEW_VERDICTS, ROLES, SESSION_END_REASONS, UNCONFIRMED_AS, type EventType, type ReviewKind, ACTION_VIAS, JOB_PHASES, REVIEW_KINDS, SHIFT_MODES, SHIFT_THEN, MINT_KINDS, FINISH_STEPS, TEND_STEPS, WORK_DISCARD_REASONS, KEPT_REASONS } from '../domain/types.ts';
import { DISMISSED_BY } from '../domain/locked.ts'; import { PARK_VIAS } from '../domain/park-ask.ts'; import { JOB_MOVES } from '../domain/checkpoints.ts'; import { LEGACY_EVENT_SCHEMAS, LEGACY_EVENT_TYPES } from './legacy.ts';
import { ARTIFACT_EVENT_SCHEMAS } from './artifact-schemas.ts'; import { JOB_EGRESS_EVENT_SCHEMAS } from './job-egress-schemas.ts'; import { SECURITY_CONTROLS_EVENT_SCHEMAS } from './security-controls-schemas.ts'; import { MONITOR_SETTINGS_EVENT_SCHEMAS } from './monitor-settings-schemas.ts'; import { AGENT_CALL_EVENT_SCHEMAS } from './agent-call-schemas.ts'; import { RED_EVENT_SCHEMAS } from './red-schemas.ts'; import { UI_AUDIT_EVENT_SCHEMAS } from './ui-audit-schemas.ts'; import { WORKFLOW_EVENT_SCHEMAS } from './workflow-schemas.ts'; import { MACHINE_MEMORY_EVENT_SCHEMAS } from './machine-memory-schemas.ts'; import { MACHINE_DISK_EVENT_SCHEMAS } from './machine-disk-schemas.ts'; import { MACHINE_DRAIN_EVENT_SCHEMAS } from './machine-drain-schemas.ts'; import { SANDBOX_HOST_EVENT_SCHEMAS } from './sandbox-host-schemas.ts'; import { KEPT_WORK_EVENT_SCHEMAS } from './kept-work-schemas.ts'; import { GIVE_BACK_EVENT_SCHEMAS } from './give-back-schemas.ts'; import { EVENT_LOOP_EVENT_SCHEMAS } from './event-loop-schemas.ts'; import { PREEMPTION_EVENT_SCHEMAS } from './preemption-schemas.ts'; import { SKILL_LIBRARY_EVENT_SCHEMAS } from './skill-library-schemas.ts'; import { PUSH_REQUIREMENT_EVENT_SCHEMAS } from './push-requirement-schemas.ts'; import { DELIVERY_SETTINGS_EVENT_SCHEMAS } from './delivery-settings-schemas.ts'; import { STEP_SCHEDULE_EVENT_SCHEMAS } from './step-schedule-schemas.ts'; import { INDEX_REFRESH_EVENT_SCHEMAS } from './index-refresh-schemas.ts'; import { REPO_MEMORY_EVENT_SCHEMAS } from './repo-memory-schemas.ts'; import { WAITING_ROOM_EVENT_SCHEMAS } from './waiting-room-schemas.ts'; import { CONDUCTOR_EVENT_SCHEMAS } from './conductor-schemas.ts'; import { USAGE_ALERT_EVENT_SCHEMAS } from './usage-alert-schemas.ts'; import { FINANCIALS_EVENT_SCHEMAS } from './financials-schemas.ts'; import { USAGE_PULL_EVENT_SCHEMAS } from './usage-pull-schemas.ts'; import { USAGE_PRICING_EVENT_SCHEMAS } from './usage-pricing-schemas.ts'; import { WEBHOOK_HEALTH_EVENT_SCHEMAS } from './webhook-health-schemas.ts';
import { PROXY_OPS } from '../github-proxy/policy.ts';
import { ITEM_EVENT_SCHEMAS, TLDR_EVENT_SCHEMAS } from './card-text.ts';
import { INTAKE_EVENT_SCHEMAS } from './intake-schemas.ts'; import { WORK_ITEM_EVENT_SCHEMAS } from './work-item-schemas.ts';
import { LANE_TUNING_EVENT_SCHEMAS } from './lane-tuning-schemas.ts'; import { MODEL_CHOICES, MODEL_ROUTING_RECORDED } from '../domain/model-routing.ts'; import { PROMPT_FILTERS } from '../domain/prompt-filters.ts';
import { THREAD_ASK_EVENT_SCHEMAS } from './thread-ask-schemas.ts'; import { GITLAB_EVENT_SCHEMAS } from './gitlab-schemas.ts'; import { NOTE_EVENT_SCHEMAS } from './note-schemas.ts'; import { TRUST_EVENT_SCHEMAS } from './trust-schemas.ts'; import { ISSUE_DRAFT_EVENT_SCHEMAS } from './issue-draft-schemas.ts'; import { TERMINAL_EVENT_SCHEMAS } from './terminal-schemas.ts'; import { CHANGE_KIND_EVENT_SCHEMAS, changeKinds } from './change-kind-schemas.ts';
import { advice, adviceAction, answerHold, bugReportEvents, contributionEvents, pointedJobEvents, githubWatchEvents, driftEvents, holdPlan, infraPlanEvents, apiGrantEvents, routingPolicyEvents, issueLineageEvents, waitOn, waitPlan, jobSourceRef, jobSpec, jobStatus, specFromConfig, lanePlan, rateLimiterEvents, repoChecksEvents, startPlan, stateBackend, taskCount, vaultGrantEvents, windowsStepEvents, sandboxRequestEvents, landingBatchEvents } from './parts.ts';

const strict = z.strictObject;
// A point from before (issue #679 removed `question-answer`) stays valid in the events that name it.
const decisionPoint = z.enum(EVENT_DECISION_POINTS);
const decisionPointSettings = z.strictObject({ mode: z.enum(MINOR_DECISION_MODES), threshold: z.number().min(0).max(1) });
const gateActor = z.enum(['user', 'pre-sort', 'watcher', 'conductor']);
const queueGate = strict({ mode: z.enum(QUEUE_GATE_MODES), autoAcceptPerHour: z.number().int().min(1).nullable() });
/** Who asked the GitHub proxy (issue #563): the request, the job's machine, whether the job is the hopper's own user's. */
const skillAsked = { requestId: z.string(), machine: z.string().optional(), template: z.string().optional(), asset: z.string().optional() };
// `as`: the GitHub login that acted for the job, its own user's (issue #1380). `own`, `forUser`, `job`: only in events
// recorded before, when the hopper acted with its oldest user's connection for every job.
const proxyAsked = { requestId: z.string(), machine: z.string().optional(), as: z.string().optional(), own: z.boolean().optional(), forUser: z.string().optional(), job: z.string().optional() };
// Who answered a job's read (issue #1074): GitHub now, or the repo-query cache.
const proxyOp = z.enum(PROXY_OPS), answerSource = z.enum(['github', 'cache', 'hopper']);
/** A question stage: an escalation level's instance name, or `human`. */
const stage = z.string().min(1);
// Additive on every question event (issue #485): the raising machine, the question's snapshot. Absent: not known.
// Who acted on a problem, a hand-off or a failure (issue #623): the person, and the way (the UI or the operator CLI).
const acting = { person: z.string(), via: z.enum(ACTION_VIAS) };
const actingIfPerson = { person: acting.person.optional(), via: acting.via.optional() };
const raisedBy = strict({ machineId: z.string(), name: z.string().optional(), laneId: z.string().optional() }).optional();

/**
 * A review section's events (issues #537, #543), the same for every one: a job asked for one, the item and each version
 * (`<first part>`: its first part, a proposal's TL;DR (v2, issue #651; v1: its goal), a report's question), its review by the reviewer levels and a
 * person, and its sign-off. Every one but `<prefix>.asked` names its item (`proposalId`, `researchId`) and the version
 * it is at, and the raising machine, as question events do; `priority`, `high`: the job's live priority.
 */
function reviewEvents(kind: ReviewKind) {
  const t = REVIEW_SECTIONS[kind];
  const first = t.parts[0]!.id;
  const item = { [t.idField]: z.string(), version: z.number().int().min(1), raisedBy, priority: z.number().optional(), high: z.boolean().optional() };
  const headline = { [first]: z.string().optional() };
  return {
    // `by: jev` (issue #655): Jev's kind check (the point `intake-kind`, active) asked a work job for it before it started.
    asked: strict({ by: z.enum(['user', 'jev']) }),
    // `paths` (issue #651): how many paths a proposal's version has.
    submitted: strict({ ...item, ...headline, missing: z.array(z.enum(t.parts.map((p) => p.id) as [string, ...string[]])), paths: z.number().int().min(0).optional() }),
    escalated: strict({ ...item, target: stage, reason: z.string(), ...headline }),
    // `tldr` (issue #569, additive): what a notification leads with — the TL;DR, else the agent's summary.
    escalated_to_human: strict({ ...item, reason: z.string(), tldr: z.string().optional() }),
    // `paths` (issue #651, additive): the paths a level added to a proposal, and those it found not viable, by id.
    reviewed: strict({ ...item, stage, verdict: z.enum(REVIEW_VERDICTS), notes: z.string(), error: z.string().optional(), paths: strict({ added: z.array(z.string()), notViable: z.array(z.string()) }).optional() }),
    // `decision`: what sent it back — a level's or a person's request for changes, a person's dig deeper or steer (additive).
    revision_requested: strict({ ...item, stage, decision: z.enum(REVIEW_DECISIONS).optional(), notes: z.string(), by: z.string().optional() }),
    // `then` (issue #548, additive): accepted in a switched phase, what the person picked for the job next.
    // `selected` (issue #651, additive): a proposal's paths the person continues with, each with its note.
    accepted: strict({ ...item, stage, by: z.string().optional(), notes: z.string().optional(), then: z.enum(SHIFT_THEN).optional(), selected: z.array(strict({ id: z.string(), note: z.string().optional() })).optional() }),
    rejected: strict({ ...item, stage, by: z.string().optional(), notes: z.string().optional() }),
    cancelled: strict({ ...item, reason: z.string() }),
  };
}
const proposal = reviewEvents('proposal');
const research = reviewEvents('research');

// Every auth event (issue #476) names its login, its kind and its tool; never the login's URL or code.
const login = { loginId: z.string(), kind: z.enum(LOGIN_KINDS), tool: z.string().min(1) };

// Additive (issue #535): the job's live priority, and whether it is high priority, on what waits on a job or tells of it.
const priority = { priority: z.number().optional(), high: z.boolean().optional() };
const priorityLaneSettings = strict({
  highPriority: z.number(), count: z.number().int(), whenIdle: z.enum(PRIORITY_LANE_IDLE), windowDays: z.number(), minRuns: z.number().int(),
  manual: z.array(z.string()).optional(),
});

// Blast radius (issue #542): a level, what a discovery changed, the settings an admin saves.
const radiusLevel = z.enum(RADIUS_LEVELS);
/** An operation on an asset (issues #559, #584). */
const asset = strict({ kind: z.enum(ASSET_KINDS), name: z.string() });
const operationProfile = strict({ operation: z.enum(OPERATIONS), asset });
const discoveryChanges = strict({
  first: z.boolean(), added: z.array(z.string()), removed: z.array(z.string()), level: strict({ from: radiusLevel, to: radiusLevel }).optional(),
});
const blastRadiusSettings = strict({
  gateAt: z.enum(GATE_AT),
  pass: strict({ labels: z.array(z.string()), repos: z.array(z.string()), minPriority: z.number().int().optional() }),
  rules: strict({ prodPatterns: z.array(z.string()), prodAccounts: z.array(z.string()), unconfirmed: z.enum(UNCONFIRMED_AS) }),
  actors: z.array(strict({ machineId: z.string(), purpose: z.string(), expected: radiusLevel })),
  everyMinutes: z.number().int(),
});

// softLanes: since issue #2091; absent on the events before it.
const usageLimits = strict({ soft: z.number().min(0).max(1), hard: z.number().min(0).max(1), softLanes: z.number().int().min(0).optional() });

const problemScope = strict({ machineId: z.string().optional(), executor: z.string().optional() });

const divergence = strict({
  jobId: z.string(), advice: adviceAction,
  native: z.enum(['start', 'hold']), withAdvice: z.enum(['start', 'hold']), note: z.string(),
});

// Phase shifts (issue #548): a phase, a review kind, the settings an admin saves.
const phase = z.enum(JOB_PHASES);
const reviewKind = z.enum(REVIEW_KINDS);
// `changeKinds` (additive, issue #1076): absent on a change made before it, and while the built-in rule holds.
const yoloMode = strict({ on: z.boolean(), repos: z.record(z.string(), z.boolean()), changeKinds: changeKinds.optional(), push: z.array(z.string()).optional() });
// `holdHighPriority` (additive, issue #679): absent on a change made before it, which held high-priority jobs.
const autoAnswerSettings = strict({ enabled: z.boolean(), threshold: z.enum(CONFIDENCES), holdHighPriority: z.boolean().optional() });
const usageEventSettings = strict({ off: z.array(z.string()), retentionDays: z.number().int().min(1), receiver: z.array(z.string()).optional(), proxy: z.array(z.string()).optional() }); const autoParkSettings = strict({ minutes: z.number().min(0), highPriorityMinutes: z.number().min(0) }); const tokenBudgetSettings = strict({ jobTokens: z.number().min(0), jobCostUsd: z.number().min(0), dayTokens: z.number().min(0).optional(), dayCostUsd: z.number().min(0).optional(), repoDayTokens: z.number().min(0).optional(), repoDayCostUsd: z.number().min(0).optional(), monthTokens: z.number().min(0).optional(), monthCostUsd: z.number().min(0).optional(), repoMonthTokens: z.number().min(0).optional(), repoMonthCostUsd: z.number().min(0).optional(), projectMonthTokens: z.number().min(0).optional(), projectMonthCostUsd: z.number().min(0).optional() });
// `forkParent`: on a change made before issue #2335, which removed the setting (a fork's parent always parks).
const phaseShiftSettings = strict({ defaultMode: z.enum(SHIFT_MODES), forkParent: z.enum(['wait', 'park']).optional(), levels: z.array(z.string()) });

export const EVENT_SCHEMAS = {
  // `source`: the item the job was pulled from (phase 3; additive, so still v1). `forkOf`: a fork's parent job and
  // question, and what it was forked for (issue #548; additive).
  'job.queued': strict({
    spec: jobSpec, priority: z.number(), source: jobSourceRef.optional(),
    forkOf: strict({ jobId: z.string(), questionId: z.string(), kind: reviewKind }).optional(),
    // A follow-on of an accepted proposal (issue #651; additive): its parent job, the proposal and the path it continues.
    followOn: strict({ jobId: z.string(), proposalId: z.string(), pathId: z.string() }).optional(),
  }),
  // v3: no `mode` (issue #211: the advice is always applied). v2: advice without top-level `jevUsed`.
  'job.prioritized': strict({ advice, statusAtAdvice: jobStatus }),
  'job.held': strict({ reason: z.string() }),
  'job.approved': strict({}),
  'job.claimed': strict({ attempts: z.number().int(), effectivePriority: z.number(), reason: z.string() }),
  'job.started': strict({ attempts: z.number().int() }),
  // v2 (issue #794): the job's task count, never a fraction of time; a message, a count, or both.
  'job.progressed': strict({ message: z.string().optional(), tasks: taskCount.optional() }),
  // `partlyDone` (issue #579, additive): the URL of the job's own pull request that ships part of its item.
  'job.finished': strict({ result: z.unknown(), partlyDone: z.string().optional() }),
  // `failureCode` (issue #3477, additive).
  'job.failed': strict({ error: z.string(), failureCode: strict({ status: z.number().int(), code: z.string() }).optional(), ...priority }),
  'job.cancelled': strict({ reason: z.string(), note: z.string().optional() }),
  'job.requeued': strict({ from: z.string(), reason: z.string() }),
  'job.parked': strict({ from: z.enum(['running', 'waiting_answer']), machineId: z.string().optional(), auto: z.literal(true).optional(), why: z.string().optional(), by: z.string().optional(), via: z.enum(PARK_VIAS).optional(), reason: z.string().optional(), until: z.string().optional(), move: z.enum(JOB_MOVES).optional() }),
  // `elsewhere` (issue #921, additive): picked up to resume on another machine from its checkpoint. `job.checkpointed`
  // (issue #921): a checkpoint taken on `machineId`; `bytes` compressed, whether it holds the agent session, the commits not pushed.
  'job.unparked': strict({ to: z.enum(['queued', 'waiting_answer']), elsewhere: z.literal(true).optional(), by: z.string().optional(), via: z.enum(PARK_VIAS).optional(), until: z.string().optional(), fired: z.string().optional() }), 'job.checkpointed': strict({ machineId: z.string(), bytes: z.number().int(), session: z.boolean(), commits: z.number().int() }),
  // A person's Continue names its hand-off (issue #551); the assessor's, its failure record (issue #630).
  'job.continued': strict({ handoffId: z.string().optional(), recordId: z.string().optional(), keptWork: z.literal(true).optional(), auto: z.literal(true).optional() }),
  'job.reattached': strict({ reason: z.string() }),
  'job.link_lost': strict({ machine: z.string(), since: z.string(), failsAt: z.string() }),
  // A job's own wait (issue #483).
  'job.waiting': strict({ for: z.string(), until: z.string().optional(), on: waitOn.optional(), ownCommand: z.literal(true).optional() }), 'job.own_command_nudged': strict({ delivered: z.boolean() }),
  'job.wait_ended': strict({ by: z.enum(['person', 'hopper']), note: z.string().optional(), check: z.string().optional(), comment: z.string().optional(), conflicting: z.string().optional() }), 'job.wait_overdue': strict({ deadline: z.string(), result: z.string() }), 'job.own_command_stuck': strict({}), 'job.wait_polled': strict({ on: waitOn }), 'job.waited_pull_request_ended': strict({ pullRequest: z.string(), state: z.enum(['merged', 'closed']) }), 'job.waited_items_ended': strict({ items: z.array(strict({ url: z.string(), state: z.string() })).min(1) }),
  'job.reprioritized': strict({ from: z.number(), to: z.number(), reason: z.string() }),
  'job.respecified': strict({ from: specFromConfig, to: specFromConfig }), 'job.model_escalated': strict({ from: z.enum(MODEL_CHOICES), to: z.enum(MODEL_CHOICES), model: z.string(), after: z.string(), why: z.string() }), 'job.budget_set': strict({ from: strict({ jobTokens: z.number(), jobCostUsd: z.number() }).optional(), to: strict({ jobTokens: z.number(), jobCostUsd: z.number() }), by: z.string() }),
  'lane.opened': strict({}),
  'lane.closed': strict({ reason: z.string() }), 'lane.unhealthy': strict({ failures: z.number().int().positive(), error: z.string(), since: z.string(), until: z.string() }),
  'decision.made': strict({
    // v3: no `routerMode` (issue #211). v2: divergences carry `withAdvice` (was withJev).
    decisionId: z.string(), trigger: z.string(),
    starts: z.array(startPlan), holds: z.array(holdPlan), lanes: z.array(lanePlan), divergences: z.array(divergence),
    // Additive (issue #381): the jobs left queued for want of a lane, with the lane cap that binds.
    waits: z.array(waitPlan).optional(),
  }),
  'question.asked': strict({ questionId: z.string(), text: z.string(), detectedBy: z.string(), raisedBy, ...priority }),
  // v2: `target` is the stage entered (an instance name or `human`), no longer opus | fable | human.
  'question.escalated': strict({
    questionId: z.string(), target: stage, reason: z.string(), text: z.string(), jobId: z.string(),
    goal: z.string().optional(), answerUrl: z.string().optional(),
    notifyCount: z.number().int().optional(), renotify: z.boolean().optional(),
    // Additive (issue #376): the question is a dialog the agent denies by itself at this time.
    lapsesAt: z.string().optional(),
    // Additive (issue #569), at the human stage: what a notification leads with — the TL;DR, else the agent's summary.
    tldr: z.string().optional(),
    raisedBy, ...priority,
  }),
  // Only the human stage, once per question reaching it; never a level hop or a re-notification.
  // `holds` (additive, issue #679): every hold on the level's answer that sent it, strongest first.
  'question.escalated_to_human': strict({
    questionId: z.string(), reason: z.string(), text: z.string(), jobId: z.string(),
    goal: z.string().optional(), answerUrl: z.string(), notifyCount: z.number().int(),
    lapsesAt: z.string().optional(), tldr: z.string().optional(), raisedBy, ...priority, holds: z.array(answerHold).optional(),
  }),
  // v2: `by` is whose answer was typed: the escalation level instance that answered, or `human`.
  // `via: "pane"`: the owner typed it into the job's pane, not the UI (additive, still v2).
  // `auto`, `confidence` (additive, issue #632): a level's answer that went into the job with no person, and how sure it was.
  'question.answered': strict({
    questionId: z.string(), by: stage, answer: z.string(), via: z.literal('pane').optional(), auto: z.literal(true).optional(), confidence: z.enum(CONFIDENCES).optional(), raisedBy,
  }),
  // Issue #632: a person corrected a level's auto-answer; the job gets the correction.
  'question.corrected': strict({ questionId: z.string(), level: stage, was: z.string(), answer: z.string(), by: z.string(), raisedBy }),
  // `answer` is the close text typed into the job in place of an answer.
  'question.closed': strict({ questionId: z.string(), answer: z.string(), raisedBy }),
  // Nothing is typed into the job; a job still waiting on it is cancelled (job.cancelled, reason `question dismissed`). Cancelled (issue #1457): its job ended or is gone.
  'question.dismissed': strict({ questionId: z.string(), raisedBy }), 'question.cancelled': strict({ questionId: z.string(), raisedBy }),
  'question.expired': strict({ questionId: z.string(), after_ms: z.number(), raisedBy }),
  // Issue #376: nobody answered; the agent denied its dialog by itself when the countdown ran out.
  'question.lapsed': strict({ questionId: z.string(), lapsesAt: z.string(), raisedBy }),
  // Self-update (issue #44): commits are full shas; `ref` is the branch of the channel.
  'update.available': strict({ from: z.string(), to: z.string(), ref: z.string(), changes: z.number().int(), pullRequest: z.number().int().optional() }),
  'update.started': strict({ from: z.string(), to: z.string(), ref: z.string() }),
  'update.applied': strict({ from: z.string(), to: z.string(), ref: z.string() }),
  'update.failed': strict({ to: z.string(), error: z.string() }), 'install.seen': strict({ commit: z.string(), branch: z.string(), from: z.string().optional(), mergeCommits: z.array(z.string()) }),
  // The plugin store (issue #75): `commit` is the store's full sha the plugin was installed from.
  'plugin.installed': strict({ id: z.string(), role: z.enum(ROLES), commit: z.string() }),
  'plugin.removed': strict({ id: z.string() }),
  // The queue gate (issue #159): `by` let the job through (the pre-sort, or the user), or turned it away.
  'job.accepted': strict({ by: gateActor }),
  'job.rejected': strict({ by: gateActor, reason: z.string().min(1) }),
  'queue.ordered': strict({ jobIds: z.array(z.string()) }),
  'queue.gate_changed': strict({ from: queueGate, to: queueGate }),
  // Operator-led work (issue #318): an operator took the waiting job by hand; it holds no lane and is never run.
  'job.claimed_by_operator': strict({}),
  // Run again (a re-run, issue #313): the user gave a failed job's item back to its source to run again.
  // `assessor` (issue #509): the failure assessor ran it again — a retry, a redirect, a release of a held job.
  'job.rerun': strict({ by: z.enum(['user', 'assessor', 'tending', 'reconciler']), nextJobId: z.string().optional(), ...actingIfPerson }),
  // A person sent the job's open pull request back for rework (issue #724): the new job reworks it, told the notes.
  'job.rework_requested': strict({ pullRequest: z.string(), notes: z.string(), nextJobId: z.string(), ...actingIfPerson }),
  // A locked entry dismissed (issue #355): the failed job stays failed, out of the queue.
  'job.dismissed': strict({ by: z.enum(DISMISSED_BY) }),
  'job.work_kept': strict({ paths: z.array(z.string()).min(1), reasons: z.record(z.string(), z.array(z.enum(KEPT_REASONS)).min(1)).optional() }),
  // `discarded` (issue #1010): a person discarded the kept work, unpushed; who, and the way. Or the sweep did, and `reason`
  // says why nobody waits on it (issue #1187).
  'job.work_removed': strict({ paths: z.array(z.string()).min(1), discarded: z.literal(true).optional(), gone: z.literal(true).optional(), reason: z.enum(WORK_DISCARD_REASONS).optional(), ...actingIfPerson }),
  // Issue #371: the job's cleanup could not reach its machine; it is tried again until it goes through.
  'job.cleanup_deferred': strict({ error: z.string() }),
  'job.cleaned_up': strict({ deferredAt: z.string().optional(), dueAt: z.string().optional(), by: z.enum(['user']).optional(), closed: z.number().int().nonnegative().optional() }),
  // Assignment drift (issue #387): the started job's item is no longer, or again, assigned to the account it was taken for.
  'job.unassigned': strict({ assignee: z.string() }),
  'job.reassigned': strict({ assignee: z.string() }),
  // Intake stopped (issue #358): a job source in error past the stall threshold, and a connected account whose sign-in ended.
  'source.stalled': strict({ source: z.string(), kind: z.string(), error: z.string(), since: z.iso.datetime() }),
  // `key`: a further connected account's (issue #1448); absent: the first's.
  'connected_account.expired': strict({ provider: z.enum(CONNECTED_ACCOUNT_PROVIDERS), key: z.string().optional(), account: z.string(), reason: z.string() }),
  'connected_account.renewed': strict({ provider: z.enum(CONNECTED_ACCOUNT_PROVIDERS), key: z.string().optional(), account: z.string(), expiresAt: z.string().optional() }),
  'connected_account.renewal_failed': strict({ provider: z.enum(CONNECTED_ACCOUNT_PROVIDERS), key: z.string().optional(), account: z.string(), code: z.string() }),
  // A UI session of the user's ended (issue #439), and why: early logouts can be told apart.
  'ui_session.ended': strict({ reason: z.enum(SESSION_END_REASONS), realm: z.string() }),
  // Intake (issues #440, #652): src/events/intake-schemas.ts.
  ...INTAKE_EVENT_SCHEMAS,
  // Logins (issue #476): a login a job or run waits on, handled apart from questions. `run`: the executor or escalation level.
  // `host` (issue #698): the host of the URL to open, never its path or query.
  'auth.pending': strict({ ...login, host: z.string().optional(), expiresAt: z.iso.datetime(), intervalSec: z.number().int().positive().optional(), run: z.string(), questionId: z.string().optional(), renewed: z.boolean().optional(), ...priority }),
  'auth.completed': strict({ ...login, by: z.enum(['requester']).optional() }),
  // `renewing` (issue #1016): the job was asked for a new code by itself (`onExpiry: renew`).
  'auth.expired': strict({ ...login, expiresAt: z.iso.datetime(), renewing: z.boolean().optional() }),
  'auth.cancelled': strict({ ...login, by: z.enum(['user', 'superseded']), supersededBy: z.string().optional() }), 'auth.failed': strict({ ...login, reason: z.string().min(1), by: z.enum(['requester']).optional() }),
  // Issue #1110: `by: requester`, the job that asked said so; reopened, a completed login it says does not work; dismissed, put away.
  'auth.reopened': strict({ ...login, reason: z.string().min(1) }), 'auth.dismissed': strict({ ...login, by: z.enum(['user']) }),
  // The failure assessor (issue #509): its judgement of a failed job, and the problems it groups shared causes into.
  'job.assessed': strict({
    recordId: z.string(), signature: z.string(), class: z.enum(FAILURE_CLASSES), decision: z.enum(FAILURE_DECISIONS),
    reasons: z.array(z.string()), summary: z.string(), attempt: z.number().int().min(1), auto: z.boolean(),
    causeId: z.string().optional(), problemId: z.string().optional(), retryAt: z.iso.datetime().optional(), ...priority,
  }),
  'failure.grouped': strict({
    problemId: z.string(), signature: z.string(), title: z.string(), opened: z.boolean(), general: z.boolean(),
    decision: z.enum(['hold', 'redirect']), scope: problemScope, affected: z.number().int().min(1),
  }),
  'failure.resolved': strict({ problemId: z.string(), title: z.string(), by: z.enum(['user', 'check', 'probe']), released: z.number().int().min(0), ...actingIfPerson, note: z.string().optional() }),
  'failure.released': strict({ problemId: z.string(), title: z.string(), released: z.number().int().min(1), ...acting }),
  // Needs a person (issue #516): a failed job handed off to a person, and the hand-off ending.
  'handoff.opened': strict({
    handoffId: z.string(), reason: z.enum(HANDOFF_REASONS), summary: z.string(), notify: z.boolean(),
    recordId: z.string().optional(), decision: z.enum(FAILURE_DECISIONS).optional(), class: z.enum(FAILURE_CLASSES).optional(), ...priority,
  }),
  'handoff.closed': strict({ handoffId: z.string(), end: z.enum(HANDOFF_ENDS), nextJobId: z.string().optional(), resolution: z.enum(HANDOFF_RESOLUTIONS).optional(), ...actingIfPerson }),
  // What an open hand-off's work showed at its source (issue #621), when it changed.
  'handoff.checked': strict({ handoffId: z.string(), item: z.enum(WORK_ITEM_STATES), pullRequests: z.number().int().min(0), shipped: z.boolean() }),
  // The usage limits set in the UI (issue #522): what the decider used before, and what it uses from now on.
  'usage.limits_changed': strict({ from: usageLimits, to: usageLimits }),
  // Priority lanes (issue #535): the lanes high-priority jobs get first changed, chosen by reliability, by an admin,
  // or by a settings change; and the settings an admin saved.
  'priority_lanes.changed': strict({ from: z.array(z.string()), to: z.array(z.string()), by: z.enum(['reliability', 'manual', 'settings']) }),
  'priority_lanes.settings_changed': strict({ from: priorityLaneSettings, to: priorityLaneSettings }),
  // Proposals (issue #537) and Research (issue #543): review sections, their events built alike (reviewEvents).
  'proposal.asked': proposal.asked,
  'proposal.submitted': proposal.submitted,
  'proposal.escalated': proposal.escalated,
  'proposal.escalated_to_human': proposal.escalated_to_human,
  'proposal.reviewed': proposal.reviewed,
  'proposal.revision_requested': proposal.revision_requested,
  'proposal.accepted': proposal.accepted,
  'proposal.rejected': proposal.rejected,
  'proposal.cancelled': proposal.cancelled,
  // Issue #651: an accepted proposal's selected paths, each continuing as its follow-on job, on the parent job's timeline.
  'proposal.followed_on': strict({ proposalId: z.string(), version: z.number().int().min(1), followOns: z.array(strict({ pathId: z.string(), jobId: z.string() })), ...priority }),
  'research.asked': research.asked,
  'research.submitted': research.submitted,
  'research.escalated': research.escalated,
  'research.escalated_to_human': research.escalated_to_human,
  'research.reviewed': research.reviewed,
  'research.revision_requested': research.revision_requested,
  'research.accepted': research.accepted,
  'research.cancelled': research.cancelled,
  // Blast radius (issue #542): a machine's discovery changed what it holds, or could not run; a discovery raised its
  // level; an actor machine's rating is not the level declared for it; an admin saved the settings; a person let a job
  // held at the gate through.
  'machine.discovered': strict({ machineId: z.string(), level: radiusLevel, changes: discoveryChanges }),
  'machine.discovery_failed': strict({ machineId: z.string(), error: z.string() }),
  'machine.radius_grew': strict({ machineId: z.string(), from: radiusLevel, to: radiusLevel }),
  'machine.actor_mismatch': strict({ machineId: z.string(), expected: radiusLevel, found: radiusLevel }),
  'blast_radius.settings_changed': strict({ from: blastRadiusSettings, to: blastRadiusSettings }),
  'job.gate_passed': strict({ reason: z.string().optional() }),
  // Decider calls (issue #550): Jev picked (or failed to), what was decided after it compared with its pick, a
  // person's override of one, an admin's change to a decision point's settings.
  'minor_decision.picked': strict({
    pickId: z.string(), point: decisionPoint, by: z.literal('jev'), options: z.array(strict({ id: z.string(), label: z.string() })),
    pick: z.string().optional(), confidence: z.number().min(0).max(1).optional(), error: z.string().optional(), categories: z.array(z.enum(RISK_CATEGORIES)).optional(),
    mode: z.enum(MINOR_DECISION_MODES), threshold: z.number().min(0).max(1), applied: z.boolean(),
    notApplied: z.enum(NOT_APPLIED).optional(), consequential: z.array(z.string()).optional(), questionId: z.string().optional(),
    machineId: z.string().optional(),
  }),
  'minor_decision.compared': strict({ pickId: z.string(), point: decisionPoint, pick: z.string(), actual: z.string(), agreed: z.boolean(), decidedBy: z.string() }),
  'minor_decision.overridden': strict({ pickId: z.string(), point: decisionPoint, pick: z.string().optional(), actual: z.string() }),
  'minor_decision.settings_changed': strict({ point: decisionPoint, from: decisionPointSettings, to: decisionPointSettings }),
  // Phase shifts (issue #548): a job moved into or out of a phase; a fork spun off a question, and its result.
  'job.phase_changed': strict({
    from: phase, to: phase, reason: z.string(), mode: z.enum(['switch']).optional(), questionId: z.string().optional(), note: z.string().optional(), by: z.string().optional(),
  }),
  'job.forked': strict({
    forkId: z.string(), to: reviewKind, mode: z.literal('fork'), questionId: z.string(), note: z.string().optional(), by: z.string(),
    parent: z.enum(['waiting', 'parked']), ...priority,
  }),
  'job.fork_resolved': strict({ forkId: z.string(), kind: reviewKind, questionId: z.string(), decision: z.enum(['accept', 'reject']), delivered: z.boolean(), question: z.enum(['open', 'answered', 'closed', 'dismissed', 'expired', 'lapsed', 'cancelled', 'missing']).optional() }),
  'phase_shifts.settings_changed': strict({ from: phaseShiftSettings, to: phaseShiftSettings }),
  'auto_answer.settings_changed': strict({ from: autoAnswerSettings, to: autoAnswerSettings, by: z.string() }),
  'auto_park.settings_changed': strict({ from: autoParkSettings, to: autoParkSettings, by: z.string() }), 'token_budget.settings_changed': strict({ from: tokenBudgetSettings, to: tokenBudgetSettings, by: z.string() }), 'usage_events.settings_changed': strict({ from: usageEventSettings, to: usageEventSettings, by: z.string() }), 'model_routing.settings_changed': strict({ from: MODEL_ROUTING_RECORDED, to: MODEL_ROUTING_RECORDED, by: z.string() }),
  ...TLDR_EVENT_SCHEMAS,
  // The vault (issue #558): names and people; never a value.
  // After done (issue #579): the job's pull request, followed after its end, merged or closed without a merge.
  // byHopper (issue #637): the hopper merged it itself, yolo mode on for its repository. person, via (issue #677): a
  // person's Merge now or Close PR, and the way. stray (issue #1420): no job followed it, and it was merged on GitHub.
  'job.pull_request_merged': strict({ pullRequest: z.string(), part: z.boolean(), byHopper: z.literal(true).optional(), stray: z.literal(true).optional(), ...actingIfPerson }),
  'job.pull_request_closed': strict({ pullRequest: z.string(), part: z.boolean(), superseded: z.string().optional(), stray: z.literal(true).optional(), ...actingIfPerson }),
  'job.pull_request_abandoned': strict({ pullRequest: z.string(), part: z.boolean() }),
  // The job's own pull request was left with merge conflicts or as a draft (issue #626): the job goes on with the fixed brief.
  'job.finish_briefed': strict({ pullRequest: z.string(), step: z.enum(FINISH_STEPS) }), 'job.checks_rerun': strict({ recordId: z.string(), pullRequest: z.string(), head: z.string(), checks: z.array(z.string()), refused: z.string().optional() }), 'job.checks_rerun_asked': strict({ recordId: z.string(), pullRequest: z.string(), head: z.string(), checks: z.array(z.string()) }),
  'job.pull_request_tended': strict({ pullRequest: z.string(), step: z.enum(TEND_STEPS), nextJobId: z.string(), ...actingIfPerson }), 'job.pull_request_base_merged': strict({ pullRequest: z.string(), commit: z.string(), resolved: z.array(z.string()) }), 'job.companion_merged': strict({ pullRequest: z.string() }), 'job.companion_rebase_filed': strict({ pullRequest: z.string(), issue: z.number().int(), url: z.string() }), 'job.pull_request_retargeted': strict({ pullRequest: z.string(), from: z.string(), to: z.string(), stray: z.literal(true).optional() }),
  'job.pull_request_followed': strict({ pullRequest: z.string(), part: z.boolean() }), ...WORK_ITEM_EVENT_SCHEMAS, ...CHANGE_KIND_EVENT_SCHEMAS, // issue #1076
  // Yolo mode (issue #579): the settings before and after, and who changed them.
  'yolo_mode.changed': strict({ from: yoloMode, to: yoloMode, by: z.string() }),
  'vault.secret_set': strict({ name: z.string(), by: z.string(), replaced: z.boolean(), rotated: z.boolean().optional(), backend: z.string().optional(), mints: asset.optional() }),
  'vault.secret_removed': strict({ name: z.string(), by: z.string() }),
  'vault.secret_read': strict({ name: z.string(), by: z.string(), purpose: z.string().optional() }), 'vault.secret_migrated': strict({ name: z.string(), from: z.string() }),
  // A master key rotation (issue #659): the short fingerprints of the key replaced and the new one, who pressed it, the counts. Never a key.
  'vault.master_key_rotated': strict({ from: z.string(), to: z.string(), by: z.string(), resealed: z.number().int().nonnegative(), unreadable: z.number().int().nonnegative() }),
  'template.saved': strict({ template: z.string(), image: z.string(), tools: z.array(z.string()).optional(), egress: z.array(z.string()).optional(), bastionTargets: z.array(z.string()).optional(), secrets: z.array(z.string()), profiles: z.array(operationProfile.extend({ backend: stateBackend.optional() })).optional(), probeMarks: z.record(z.string(), z.enum(['expect-denied', 'skip'])).optional(), by: z.string() }),
  'template.checked': strict({ template: z.string(), state: z.enum(['passed', 'failed']), failed: z.array(z.string()), problem: z.string().optional(), artifact: z.string().optional() }),
  'template.check_requested': strict({ template: z.string(), by: z.string() }),
  'template.removed': strict({ template: z.string(), by: z.string() }),
  'vault.approved': strict({ template: z.string(), image: z.string(), tools: z.array(z.string()).optional(), egress: z.array(z.string()).optional(), bastionTargets: z.array(z.string()).optional(), secrets: z.array(z.string()), by: z.string(), jobs: z.array(z.string()).optional() }),
  'vault.revoked': strict({ template: z.string(), by: z.string() }), 'vault.read_policy_set': strict({ assets: z.array(z.string()), by: z.string() }),
  'template.profile_approved': strict({ template: z.string(), ...operationProfile.shape, level: radiusLevel, by: z.string() }),
  'vault.delivered': strict({ name: z.string(), template: z.string(), machine: z.string(), job: z.string(), backend: z.string().optional() }),
  // A launch's agent credential (issue #708, part 10): given to a box at its launch, before it runs a job. Never the value.
  'vault.agent_credential_given': strict({ name: z.string(), template: z.string(), box: z.string(), backend: z.string().optional() }), 'vault.pod_credential_given': strict({ name: z.string(), pod: z.string(), job: z.string(), backend: z.string().optional() }),
  'vault.refused': strict({ name: z.string(), machine: z.string(), template: z.string().optional(), job: z.string().optional(), backend: z.string().optional(), reason: z.string() }),
  'vault.minted': strict({ kind: z.enum(MINT_KINDS), ...operationProfile.shape, template: z.string(), machine: z.string(), job: z.string(), credential: z.string(), decision: z.string(), expiresAt: z.string(), renewal: z.boolean(), plan: z.string().optional(), principal: z.string().optional(), bound: strict({ namespace: z.string(), secret: z.string() }).optional(), actions: z.array(strict({ action: z.string(), resource: z.string() })).optional() }),
  'vault.mint_refused': strict({ mint: strict({ kind: z.enum(MINT_KINDS), operation: z.string(), asset: z.union([asset, z.string()]) }), machine: z.string(), template: z.string().optional(), job: z.string().optional(), reason: z.string(), decision: z.string().optional(), }),
  // A read-only check's mints (issue #797): for the check box of a template, which runs no job. Never a credential.
  'vault.check_minted': strict({ kind: z.enum(MINT_KINDS), ...operationProfile.shape, template: z.string(), check: z.string(), credential: z.string(), decision: z.string(), expiresAt: z.string(), bound: strict({ namespace: z.string(), secret: z.string() }).optional() }),
  // A sandbox's token unbound (issue #1371): the Secret it was bound to deleted, so the token stops working. Never a token.
  'vault.binding_named': strict({ box: z.string(), job: z.string().optional(), credential: z.string(), namespace: z.string(), secret: z.string() }), 'vault.unbound': strict({ box: z.string(), job: z.string().optional(), credential: z.string(), namespace: z.string(), secret: z.string() }), 'vault.check_mint_refused': strict({ mint: strict({ kind: z.enum(MINT_KINDS).optional(), ...operationProfile.shape }), template: z.string(), check: z.string(), reason: z.string(), decision: z.string().optional() }),
  'vault.mint_tested': strict({ asset: z.union([asset, z.string()]), credential: z.string().optional(), roleArn: z.string().optional(), account: z.string().optional(), sessionName: z.string().optional(), arn: z.string().optional(), user: z.string().optional(), expiresAt: z.string().optional(), reason: z.string().optional(), by: z.string() }), 'vault.discovery_minted': strict({ asset, credential: z.string().optional(), expiresAt: z.string().optional(), reason: z.string().optional() }),
  // The dynamic vault (issue #583): a credential request asked, given or declined. Never a value.
  'vault.credential_asked': strict({ request: z.string(), skill: z.string(), template: z.string(), machine: z.string(), job: z.string(), why: z.string().optional() }),
  'vault.credential_given': strict({ request: z.string(), skill: z.string(), name: z.string(), kind: z.string(), template: z.string(), by: z.string(), approved: z.boolean(), jobs: z.array(z.string()) }),
  'vault.credential_declined': strict({ request: z.string(), skill: z.string(), template: z.string(), reason: z.string(), by: z.string(), jobs: z.array(z.string()) }),
  // The GitHub proxy (issue #563): a job's request done, refused, or failed at GitHub, with its own user's connection
  // (issue #1380). On the job's timeline.
  // A job's push through the hopper (issue #652): op `git.push`, the refs it named, no number or url. A repository read or
  // forked (issue #429): its url, no number; a fork names the fork. A read (a repo query, issue #1074): its `source`; `hopper`
  // (issue #1072, `pr.status`): the hopper's records answered it. A `pr wait` (issue #1072 part 2): `wait`, the watch it opened on
  // the job's stream, or `settled` or `none`. A poll (issue #1210): `poll`, how many times the job asked the same read in the window.
  // An issue create or comment (issue #1607): `key`, the resend key hopper-gh sent with it; `found` (issue #1959 part 2): found
  // on GitHub by its post key, made by a send before. A direct push (issue #1806): `direct`, the refs it moved straight on the target branch. `heads` (issue #2087): the commit each ref moved to. A run list (issue #2318): no `number`, as a repository's read.
  'github_proxy.done': z.union([
    strict({ ...proxyAsked, op: proxyOp, repo: z.string(), number: z.number().int(), url: z.string(), source: answerSource.optional(), wait: z.string().optional(), poll: z.number().int().optional(), key: z.string().optional(), replayed: z.literal(true).optional(), found: z.literal(true).optional() }),
    strict({ ...proxyAsked, op: z.literal('git.push'), repo: z.string(), refs: z.array(z.string()), heads: z.array(z.string()).optional(), direct: z.array(z.string()).optional() }),
    strict({ ...proxyAsked, op: z.enum(['repo.view', 'repo.fork', 'run.list']), repo: z.string(), url: z.string(), fork: z.string().optional(), source: answerSource.optional() }),
  ]),
  // A push the shrink guard refused (issue #1096): the files it would empty or shrink.
  'github_proxy.refused': strict({ ...proxyAsked, op: z.string().optional(), repo: z.string().optional(), refs: z.array(z.string()).optional(), reason: z.string(), shrunk: z.array(strict({ path: z.string(), from: z.number().int(), to: z.number().int(), against: z.enum(['base', 'head']) })).optional(), filtered: z.array(strict({ path: z.string(), filters: z.array(z.enum(PROMPT_FILTERS)) })).optional() }),
  // A write with a resend key on its way to GitHub (`sending`, issue #1959 part 2): what a send again after a crash looks for first.
  'github_proxy.failed': strict({ ...proxyAsked, op: z.union([proxyOp, z.literal('git.push')]), repo: z.string(), refs: z.array(z.string()).optional(), error: z.string() }), 'github_proxy.sending': strict({ ...proxyAsked, op: z.enum(['issue.create', 'issue.comment', 'pr.create']), repo: z.string(), number: z.number().int().optional(), key: z.string() }),
  // Skills (issue #582): what a running job asked the hopper to set up, and the answer. On the job's timeline;
  // `decision` names Access's decision (issue #559) when a link was checked.
  'skill.listed': strict(skillAsked),
  'skill.loaded': strict({ ...skillAsked, skill: z.string(), decision: z.string().optional(), version: z.string().optional(), repoCopy: strict({ path: z.string(), tree: z.string(), commit: z.string(), changed: z.boolean() }).optional() }),
  'skill.refused': strict({ ...skillAsked, skill: z.string(), reason: z.string(), decision: z.string().optional() }),
  // Artifacts (issue #624, issue #675): src/events/artifact-schemas.ts.
  ...ARTIFACT_EVENT_SCHEMAS, ...ITEM_EVENT_SCHEMAS, ...MACHINE_MEMORY_EVENT_SCHEMAS, ...MACHINE_DISK_EVENT_SCHEMAS, ...MACHINE_DRAIN_EVENT_SCHEMAS, ...WORKFLOW_EVENT_SCHEMAS, ...SANDBOX_HOST_EVENT_SCHEMAS, ...JOB_EGRESS_EVENT_SCHEMAS, ...SECURITY_CONTROLS_EVENT_SCHEMAS, ...MONITOR_SETTINGS_EVENT_SCHEMAS, ...AGENT_CALL_EVENT_SCHEMAS, ...RED_EVENT_SCHEMAS, ...UI_AUDIT_EVENT_SCHEMAS, ...STEP_SCHEDULE_EVENT_SCHEMAS, ...INDEX_REFRESH_EVENT_SCHEMAS, ...REPO_MEMORY_EVENT_SCHEMAS, ...WAITING_ROOM_EVENT_SCHEMAS, ...CONDUCTOR_EVENT_SCHEMAS, ...USAGE_ALERT_EVENT_SCHEMAS, ...FINANCIALS_EVENT_SCHEMAS, ...USAGE_PULL_EVENT_SCHEMAS, ...USAGE_PRICING_EVENT_SCHEMAS, ...WEBHOOK_HEALTH_EVENT_SCHEMAS, ...KEPT_WORK_EVENT_SCHEMAS, ...GIVE_BACK_EVENT_SCHEMAS, ...EVENT_LOOP_EVENT_SCHEMAS, ...PREEMPTION_EVENT_SCHEMAS, ...SKILL_LIBRARY_EVENT_SCHEMAS, ...PUSH_REQUIREMENT_EVENT_SCHEMAS, ...DELIVERY_SETTINGS_EVENT_SCHEMAS, // push requirements (issue #2555), preemption (issue #1525: preemption-schemas.ts), the skill library (issue #1911), the memory alert (issue #868), the disk budget (issue #1120), a discard or a give-back that failed (issue #1194), an event loop stall (issue #1154): machine-memory-schemas.ts, machine-disk-schemas.ts, kept-work-schemas.ts, give-back-schemas.ts, event-loop-schemas.ts
  // Lane tuning (issue #688): src/events/lane-tuning-schemas.ts.
  ...LANE_TUNING_EVENT_SCHEMAS,
  ...THREAD_ASK_EVENT_SCHEMAS, ...GITLAB_EVENT_SCHEMAS, ...NOTE_EVENT_SCHEMAS, ...TERMINAL_EVENT_SCHEMAS, ...ISSUE_DRAFT_EVENT_SCHEMAS, ...TRUST_EVENT_SCHEMAS, // issues #997, #1128, #471, #655: notes to a job, the job's terminal, File an issue, quarantine
  ...bugReportEvents, ...routingPolicyEvents, ...repoChecksEvents, ...vaultGrantEvents, ...issueLineageEvents, ...rateLimiterEvents, ...contributionEvents, ...pointedJobEvents, ...githubWatchEvents, ...driftEvents, ...infraPlanEvents, ...apiGrantEvents, ...windowsStepEvents, ...sandboxRequestEvents, ...landingBatchEvents,
} satisfies Record<EventType, z.ZodType>;

export const ENVELOPE_SCHEMA = strict({
  schemaVersion: z.number().int().min(1),
  seq: z.number().int(),
  id: z.uuid(),
  // Stored events of retired types (jev.mode_changed, router.mode_changed) still read; nothing emits them.
  type: z.enum([...EVENT_TYPES, ...LEGACY_EVENT_TYPES] as unknown as [string, ...string[]]),
  at: z.iso.datetime(),
  jobId: z.string().optional(),
  laneId: z.string().optional(),
  machineId: z.string().optional(),
  decisionId: z.string().optional(),
  questionId: z.string().optional(),
  data: z.record(z.string(), z.unknown()),
});

export type ValidationResult = { ok: true } | { ok: false; issues: string[] };

const issuesOf = (prefix: string, e: z.ZodError): string[] =>
  e.issues.map((i) => `${prefix}${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`);

/** The payload schema for (type, version): the current one, or a superseded one kept for stored events. */
function schemaFor(type: string, version: number): z.ZodType | undefined {
  const current = EVENT_SCHEMA_VERSIONS[type as EventType];
  if (current === version) return EVENT_SCHEMAS[type as EventType];
  return LEGACY_EVENT_SCHEMAS[`${type}.v${version}`];
}

/** Envelope, then `data` against the schema of its own type and schemaVersion (current or superseded). */
export function validateEvent(event: unknown): ValidationResult {
  const env = ENVELOPE_SCHEMA.safeParse(event);
  if (!env.success) return { ok: false, issues: issuesOf('envelope ', env.error) };
  const { type, schemaVersion, data } = env.data;
  const schema = schemaFor(type, schemaVersion);
  if (!schema) {
    const current = EVENT_SCHEMA_VERSIONS[type as EventType];
    return { ok: false, issues: [`envelope schemaVersion: ${schemaVersion} but ${type} is ${current ? `v${current}` : 'retired'}`] };
  }
  const d = schema.safeParse(data);
  return d.success ? { ok: true } : { ok: false, issues: issuesOf(`${type} data `, d.error) };
}
