// The conductors' events (issue #3177, design.md "Conductors"): an admin's save and removal, a person's wake, a quiet
// heartbeat, a turn's start and end (part 4: also on a Signal; part 5: on a monitor's change), and its workers' delegation, end and wait passed (part 3) — together a conductor's trail. Part of EVENT_SCHEMAS (schemas.ts), with its docs
// (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { CONDUCTOR_TRIGGERS } from '../domain/conductors.ts';

export const CONDUCTOR_EVENT_SCHEMAS = {
  'conductor.saved': z.strictObject({
    by: z.string(), conductorId: z.string(), name: z.string(), created: z.boolean(), enabled: z.boolean(),
    heartbeatMinutes: z.number().int(), wakeGapMinutes: z.number().int(), wakeOn: z.array(z.string()), wakeOnEvent: z.boolean(),
    maxWorkers: z.number().int().optional(), workerRepos: z.array(z.string()).optional(), wakeOnSignals: z.array(z.string()).optional(),
    wakeOnMonitors: z.array(z.string()).optional(), monitorEveryMinutes: z.number().int().optional(), memory: z.literal(false).optional(),
  }),
  'conductor.removed': z.strictObject({ by: z.string(), conductorId: z.string(), name: z.string() }),
  'conductor.wake_asked': z.strictObject({ by: z.string(), conductorId: z.string() }),
  'conductor.heartbeat': z.strictObject({ conductorId: z.string() }),
  'conductor.turn_started': z.strictObject({ conductorId: z.string(), trigger: z.enum(CONDUCTOR_TRIGGERS), event: z.string().optional(), changes: z.number().int() }),
  'conductor.turn_ended': z.strictObject({
    conductorId: z.string(), outcome: z.enum(['finished', 'failed']), report: z.string().optional(), error: z.string().optional(),
    delegated: z.number().int().optional(), refused: z.array(z.string()).optional(),
  }),
  'conductor.delegated': z.strictObject({ conductorId: z.string(), title: z.string(), turnJobId: z.string(), waitUntil: z.string(), repo: z.string().optional() }),
  'conductor.worker_ended': z.strictObject({ conductorId: z.string(), title: z.string(), outcome: z.enum(['finished', 'failed', 'cancelled']) }),
  'conductor.worker_overdue': z.strictObject({ conductorId: z.string(), title: z.string(), waitUntil: z.string() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const CONDUCTOR_EVENT_DOCS = {
  'conductor.saved': 'An admin made or changed a conductor (issue #3177, `POST /ui/api/conductors`, `POST /ui/api/conductors/:id`): `created` for a new one; `enabled`, whether it is on (a conductor is off until a person turns it on); `heartbeatMinutes`, how often it looks when nothing woke it; `wakeOn`, the event types that are a change for it; `wakeOnEvent`, whether a change wakes it as it comes or waits for the heartbeat; `wakeGapMinutes`, the least time between two turns a change started; `maxWorkers` and `workerRepos` (part 3), how many worker jobs it may have at work and the repositories they may open a pull request on; `wakeOnSignals` (part 4), the Signal links it watches (`kind:ref` or `kind:*`), absent when none; `wakeOnMonitors` and `monitorEveryMinutes` (part 5), the pull requests, issues, branches and deployments it watches and how often it reads them, absent when it watches none; `memory` (part 6) false when it keeps no memory store of its own, absent when it keeps one. Its goal and role are on the conductor, not in the event.',
  'conductor.removed': 'An admin removed a conductor (issue #3177, `POST /ui/api/conductors/:id/remove`). A turn at work ends as its job does; no turn starts after.',
  'conductor.wake_asked': 'A person woke a conductor that is on (issue #3177, `POST /ui/api/conductors/:id/wake`): its next check starts a turn, `trigger: person`, whatever changed, once no turn is at work.',
  'conductor.heartbeat': 'A conductor\'s heartbeat saw no change of a kind it wakes on since its last turn (issue #3177): it started no turn and stays parked; the next heartbeat is `heartbeatMinutes` later. A heartbeat that sees a change starts a turn (`conductor.turn_started { trigger: heartbeat }`) and records no heartbeat.',
  'conductor.turn_started': 'The hopper started a conductor\'s turn (issue #3177), on the turn\'s job: a look-only direct query labelled `hopper:conductor`, accepted at once. `trigger` `event` (a change as it came, `event` its type), `heartbeat` (the heartbeat saw changes) `person` (a person\'s wake), `workers` (part 3: a worker job of its ended, or passed its wait) `signal` (part 4: a Signal about a link it watches came, `event` that link) or `monitor` (part 5: a pull request, an issue, a branch\'s checks or the deployments to an environment it watches changed in a meaningful way, `event` the object, as `pr owner/name#N`); `changes`, how many changes since its last turn its brief lists.',
  'conductor.turn_ended': 'A conductor\'s turn ended (issue #3177), on the turn\'s job: `outcome` `finished`, with `report`, the start of its answer (at most 2000 characters), or `failed`, with `error`. The conductor is parked again. Part 3: `delegated`, how many worker jobs the answer asked for and the hopper made (each `conductor.delegated`); `refused`, why each other ask was refused (not JSON, no title or brief, a repository the conductor does not allow, no room).',
  'conductor.delegated': 'A conductor\'s turn asked for a worker job and the hopper made it (issue #3177 part 3), on the worker\'s job: an ordinary direct job labelled `hopper:conductor-worker`, through the queue gate as any job (the conductor never accepts it), stamped as made by the turn\'s job `turnJobId` (at most its level, never `owner`). `title`; `repo`, the repository it may open a pull request on, one the conductor allows; `waitUntil`, when it is overdue. Its end wakes the conductor\'s next turn.',
  'conductor.worker_ended': 'A conductor\'s worker job ended (issue #3177 part 3), on the worker\'s job: `outcome` `finished`, `failed` or `cancelled`. The conductor takes a turn on it (`trigger: workers`), no sooner than the wake gap; its brief has the worker\'s result.',
  'conductor.worker_overdue': 'A conductor\'s worker job was still at work at `waitUntil` (issue #3177 part 3), on the worker\'s job: once; the conductor takes a turn on it (`trigger: workers`), and still takes one when the worker ends.',
} as const;

/** Its examples (examples.ts). */
export const CONDUCTOR_EVENT_EXAMPLES = {
  'conductor.saved': { by: 'Pat', conductorId: '5e7a0c11-0000-4000-8000-000000000001', name: 'release readiness', created: true, enabled: true, heartbeatMinutes: 60, wakeGapMinutes: 5, wakeOn: ['job.pull_request_merged', 'job.failed'], wakeOnEvent: true },
  'conductor.removed': { by: 'Pat', conductorId: '5e7a0c11-0000-4000-8000-000000000001', name: 'release readiness' },
  'conductor.wake_asked': { by: 'Pat', conductorId: '5e7a0c11-0000-4000-8000-000000000001' },
  'conductor.heartbeat': { conductorId: '5e7a0c11-0000-4000-8000-000000000001' },
  'conductor.turn_started': { conductorId: '5e7a0c11-0000-4000-8000-000000000001', trigger: 'event', event: 'job.pull_request_merged', changes: 1 },
  'conductor.turn_ended': { conductorId: '5e7a0c11-0000-4000-8000-000000000001', outcome: 'finished', report: 'octo/app#41 merged; the release branch is green. Nothing blocks the release.' },
  'conductor.delegated': { conductorId: '5e7a0c11-0000-4000-8000-000000000001', title: 'Fix the flaky release check', turnJobId: '5e7a0c11-0000-4000-8000-0000000000a1', waitUntil: '2026-12-04T10:00:00.000Z', repo: 'octo/app' },
  'conductor.worker_ended': { conductorId: '5e7a0c11-0000-4000-8000-000000000001', title: 'Fix the flaky release check', outcome: 'finished' },
  'conductor.worker_overdue': { conductorId: '5e7a0c11-0000-4000-8000-000000000001', title: 'Fix the flaky release check', waitUntil: '2026-12-04T10:00:00.000Z' },
} as const;
