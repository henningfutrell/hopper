// The waiting room's events (issue #3025, design.md "The waiting room"): a person's release and hold, a dependency that
// ended, and the setting. Part of EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';

export const WAITING_ROOM_EVENT_SCHEMAS = {
  'job.room_released': z.strictObject({ by: z.string(), reason: z.string().optional() }),
  'job.room_held': z.strictObject({ by: z.string() }),
  'job.room_returned': z.strictObject({ label: z.string() }),
  'job.dependency_ended': z.strictObject({ dependency: z.string(), url: z.string(), state: z.enum(['ended', 'not_found']), open: z.number().int() }),
  'waiting_room.changed': z.strictObject({ by: z.string(), disposition: z.enum(['wait', 'auto-launch']), waitLabels: z.array(z.string()), hotLabels: z.array(z.string()), dependencyHolds: z.boolean(), overrides: z.number().int(), order: z.enum(['priority', 'oldest']).optional(), priorityLevels: z.number().int().optional() }),
  'waiting_room.ordered': z.strictObject({ by: z.string(), jobIds: z.array(z.string()) }),
} as const;

/** Its part of the event reference (docs.ts). */
export const WAITING_ROOM_EVENT_DOCS = {
  'job.room_released': 'A person released a job from the waiting room (issue #3025, `POST /ui/api/waiting-room/release`, `hopper waiting release`): it is accepted (`job.accepted { by: user }`) and may take a lane. `reason`: what held it, when something did (a wait tag, a dependency, the default disposition, a person\'s hold) — an early release of a dependency hold is recorded so. `by` is who.',
  'job.room_held': 'A person held a waiting job that has not started in the waiting room (issue #3025, `POST /ui/api/waiting-room/hold`, `hopper waiting hold`): it is no longer accepted, and nothing but a person\'s release lets it go. `by` is who. Its issue gets the wait label through the outbox (GitHub, part 3; GitLab, part 4), and a release takes it off.',
  'job.room_returned': 'A wait tag was added to the issue of an accepted job that has not started, as a sync read it (issue #3025 part 3): the job is no longer accepted and waits in the waiting room again, until the tag comes off or a person releases it. `label` is the wait tag, as the issue carries it.',
  'job.dependency_ended': 'An issue a job in the waiting room depends on (its text said `Depends on` or `Blocked by` it) ended, as the dependency pass read it (issue #3025; part 4: or it blocks the job\'s plan task in a kept work plan): `state` `ended` — the issue closed, or the pull request merged or closed —, or `not_found`, it cannot be read, and the job is flagged for a person. `dependency` is `owner/name#N`, `url` its link, `open` how many of the job\'s dependencies are still open. With none open the room lets the job go, unless something else holds it.',
  'waiting_room.changed': 'An admin set the user\'s waiting room (issue #3025, `POST /ui/api/waiting-room/settings`): `disposition`, what a job the queue gate would auto-accept does (`wait` in the room, or `auto-launch`); `waitLabels` and `hotLabels`, the label names of the wait tag and the hot tag; `dependencyHolds`, whether an open dependency holds a job; `overrides`, how many organisation, repository and source overrides there are; `order`, what orders the room after the room order (`priority` or `oldest`), and `priorityLevels`, how many priority levels there are (part 4; absent on an older event). `by` is who.',
  'waiting_room.ordered': 'A person set the waiting room order (issue #3025, `POST /ui/api/waiting-room/order`): `jobIds`, the jobs in the room first, in this order; every other job in the room lost its place. A release takes a job out of the order. `by` is who.',
} as const;

/** Its examples (examples.ts). */
export const WAITING_ROOM_EVENT_EXAMPLES = {
  'job.room_released': { by: 'Pat', reason: 'waiting room: blocked on octo/app#12' },
  'job.room_held': { by: 'Pat' },
  'job.room_returned': { label: 'hopper:wait' },
  'job.dependency_ended': { dependency: 'octo/app#12', url: 'https://github.com/octo/app/issues/12', state: 'ended', open: 0 },
  'waiting_room.changed': { by: 'Pat', disposition: 'wait', waitLabels: ['hopper:wait', 'wait'], hotLabels: ['hopper:hot', 'hot'], dependencyHolds: true, overrides: 1, order: 'priority', priorityLevels: 3 },
  'waiting_room.ordered': { by: 'Pat', jobIds: ['7d3c1e52-0000-4000-8000-000000000002', '7d3c1e52-0000-4000-8000-000000000001'] },
} as const;
