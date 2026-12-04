// The conductors' events (issue #3177, design.md "Conductors"): an admin's save and removal, a person's wake, a quiet
// heartbeat, and a turn's start and end — together a conductor's trail. Part of EVENT_SCHEMAS (schemas.ts), with its docs
// (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { CONDUCTOR_TRIGGERS } from '../domain/conductors.ts';

export const CONDUCTOR_EVENT_SCHEMAS = {
  'conductor.saved': z.strictObject({
    by: z.string(), conductorId: z.string(), name: z.string(), created: z.boolean(), enabled: z.boolean(),
    heartbeatMinutes: z.number().int(), wakeGapMinutes: z.number().int(), wakeOn: z.array(z.string()), wakeOnEvent: z.boolean(),
  }),
  'conductor.removed': z.strictObject({ by: z.string(), conductorId: z.string(), name: z.string() }),
  'conductor.wake_asked': z.strictObject({ by: z.string(), conductorId: z.string() }),
  'conductor.heartbeat': z.strictObject({ conductorId: z.string() }),
  'conductor.turn_started': z.strictObject({ conductorId: z.string(), trigger: z.enum(CONDUCTOR_TRIGGERS), event: z.string().optional(), changes: z.number().int() }),
  'conductor.turn_ended': z.strictObject({ conductorId: z.string(), outcome: z.enum(['finished', 'failed']), report: z.string().optional(), error: z.string().optional() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const CONDUCTOR_EVENT_DOCS = {
  'conductor.saved': 'An admin made or changed a conductor (issue #3177, `POST /ui/api/conductors`, `POST /ui/api/conductors/:id`): `created` for a new one; `enabled`, whether it is on (a conductor is off until a person turns it on); `heartbeatMinutes`, how often it looks when nothing woke it; `wakeOn`, the event types that are a change for it; `wakeOnEvent`, whether a change wakes it as it comes or waits for the heartbeat; `wakeGapMinutes`, the least time between two turns a change started. Its goal and role are on the conductor, not in the event.',
  'conductor.removed': 'An admin removed a conductor (issue #3177, `POST /ui/api/conductors/:id/remove`). A turn at work ends as its job does; no turn starts after.',
  'conductor.wake_asked': 'A person woke a conductor that is on (issue #3177, `POST /ui/api/conductors/:id/wake`): its next check starts a turn, `trigger: person`, whatever changed, once no turn is at work.',
  'conductor.heartbeat': 'A conductor\'s heartbeat saw no change of a kind it wakes on since its last turn (issue #3177): it started no turn and stays parked; the next heartbeat is `heartbeatMinutes` later. A heartbeat that sees a change starts a turn (`conductor.turn_started { trigger: heartbeat }`) and records no heartbeat.',
  'conductor.turn_started': 'The hopper started a conductor\'s turn (issue #3177), on the turn\'s job: a look-only direct query labelled `hopper:conductor`, accepted at once. `trigger` `event` (a change as it came, `event` its type), `heartbeat` (the heartbeat saw changes) or `person` (a person\'s wake); `changes`, how many changes since its last turn its brief lists.',
  'conductor.turn_ended': 'A conductor\'s turn ended (issue #3177), on the turn\'s job: `outcome` `finished`, with `report`, the start of its answer (at most 2000 characters), or `failed`, with `error`. The conductor is parked again.',
} as const;

/** Its examples (examples.ts). */
export const CONDUCTOR_EVENT_EXAMPLES = {
  'conductor.saved': { by: 'Pat', conductorId: '5e7a0c11-0000-4000-8000-000000000001', name: 'release readiness', created: true, enabled: true, heartbeatMinutes: 60, wakeGapMinutes: 5, wakeOn: ['job.pull_request_merged', 'job.failed'], wakeOnEvent: true },
  'conductor.removed': { by: 'Pat', conductorId: '5e7a0c11-0000-4000-8000-000000000001', name: 'release readiness' },
  'conductor.wake_asked': { by: 'Pat', conductorId: '5e7a0c11-0000-4000-8000-000000000001' },
  'conductor.heartbeat': { conductorId: '5e7a0c11-0000-4000-8000-000000000001' },
  'conductor.turn_started': { conductorId: '5e7a0c11-0000-4000-8000-000000000001', trigger: 'event', event: 'job.pull_request_merged', changes: 1 },
  'conductor.turn_ended': { conductorId: '5e7a0c11-0000-4000-8000-000000000001', outcome: 'finished', report: 'octo/app#41 merged; the release branch is green. Nothing blocks the release.' },
} as const;
