// The waiting room's events (issue #3025, design.md "The waiting room"): a person's release and hold, a dependency that
// ended, and the setting; the waiting room watcher's setting, its acts, a person's answer to one, and its runs (issue #3026). Part of EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { WATCHER_ACT_KINDS, WATCHER_LEVELS, WATCHER_TRIGGERS } from '../domain/room-watcher.ts';

/** What a watcher run read, as hashes (issue #3374, `WatcherContext`). */
const WATCHER_CONTEXT = z.strictObject({ room: z.record(z.string(), z.string()), atWork: z.record(z.string(), z.string()), settings: z.string(), ready: z.boolean() });

export const WAITING_ROOM_EVENT_SCHEMAS = {
  'job.room_released': z.strictObject({ by: z.string(), reason: z.string().optional() }),
  'job.room_held': z.strictObject({ by: z.string() }),
  'job.room_joined': z.strictObject({ by: z.string(), into: z.string(), reason: z.string().optional() }),
  'job.room_unjoined': z.strictObject({ by: z.string(), into: z.string() }),
  'job.room_join_ended': z.strictObject({ into: z.string(), status: z.enum(['finished', 'failed', 'cancelled', 'rejected', 'gone']), outcome: z.enum(['finished', 'unjoined']) }),
  'job.room_returned': z.strictObject({ label: z.string() }),
  'job.dependency_ended': z.strictObject({ dependency: z.string(), url: z.string(), state: z.enum(['ended', 'not_found']), open: z.number().int() }),
  'job.dependencies_changed': z.strictObject({ added: z.array(z.string()), removed: z.array(z.string()), open: z.number().int(), returned: z.boolean() }),
  'waiting_room.changed': z.strictObject({ by: z.string(), disposition: z.enum(['wait', 'auto-launch']), waitLabels: z.array(z.string()), hotLabels: z.array(z.string()), dependencyHolds: z.boolean(), overrides: z.number().int(), order: z.enum(['priority', 'oldest']).optional(), priorityLevels: z.number().int().optional() }),
  'waiting_room.signal_rules_changed': z.strictObject({ by: z.string(), rules: z.number().int(), approve: z.number().int(), hot: z.number().int() }),
  'waiting_room.ordered': z.strictObject({ by: z.string(), jobIds: z.array(z.string()) }),
  'waiting_room.watcher_changed': z.strictObject({ by: z.string(), level: z.enum(WATCHER_LEVELS), sweepMinutes: z.number().int().optional(), overrides: z.number().int(), sources: z.number().int(), quietHours: z.boolean() }),
  'waiting_room.watcher_acted': z.strictObject({
    actId: z.string(), runId: z.string(), kind: z.enum(WATCHER_ACT_KINDS), outcome: z.enum(['applied', 'suggested', 'skipped']), trigger: z.enum(WATCHER_TRIGGERS), event: z.string().optional(),
    level: z.enum(WATCHER_LEVELS), reason: z.string(), why: z.string().optional(), jobIds: z.array(z.string()).optional(), dependency: z.string().optional(), into: z.string().optional(),
  }),
  'waiting_room.watcher_act_settled': z.strictObject({ actId: z.string(), kind: z.enum(WATCHER_ACT_KINDS), how: z.enum(['confirmed', 'undone']), by: z.string() }),
  'waiting_room.watcher_run_started': z.strictObject({
    trigger: z.enum(['event', 'change', 'sweep']), event: z.string().optional(), room: z.number().int(), atWork: z.number().int(),
    fingerprint: z.string().optional(), changed: z.array(z.string()).optional(), context: WATCHER_CONTEXT.optional(),
  }),
  'waiting_room.watcher_run_ended': z.strictObject({ outcome: z.enum(['recorded', 'unread', 'failed']), acts: z.number().int(), dropped: z.number().int(), error: z.string().optional(), context: WATCHER_CONTEXT.optional() }),
  'waiting_room.watcher_run_skipped': z.strictObject({ event: z.string(), events: z.number().int(), fingerprint: z.string() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const WAITING_ROOM_EVENT_DOCS = {
  'job.room_released': 'A person released a job from the waiting room (issue #3025, `POST /ui/api/waiting-room/release`, `hopper waiting release`): it is accepted (`job.accepted { by: user }`) and may take a lane. `reason`: what held it, when something did (a wait tag, a dependency, the default disposition, a person\'s hold) — an early release of a dependency hold is recorded so. `by` is who.',
  'job.room_held': 'A person held a waiting job that has not started in the waiting room (issue #3025, `POST /ui/api/waiting-room/hold`, `hopper waiting hold`): it is no longer accepted, and nothing but a person\'s release lets it go. `by` is who. Its issue gets the wait label through the outbox (GitHub, part 3; GitLab, part 4), and a release takes it off.',
  'job.room_joined': 'A person joined a job in the waiting room into the job `into` (issue #3164 part 5, `POST /ui/api/waiting-room/join`): related triggers are one work item, so the job waits held in the room, joined, and does not run as a job of its own until a person releases it or unjoins it. `into` is in the room or at work, and is not itself joined. `reason`: the person\'s, when they gave one. `by` is who. The watcher\'s join is `waiting_room.watcher_acted` with kind `join`.',
  'job.room_unjoined': 'A person ended the join of a job in the waiting room (issue #3164 part 5, `POST /ui/api/waiting-room/unjoin`), a person\'s or the watcher\'s: it waits in the room again as anything else holds it. `into` is the job it was joined into. `by` is who.',
  'job.room_join_ended': 'The job `into`, which a job in the waiting room was joined into, ended (issue #3164 part 6, the join-end pass, at most once a minute): `status` is how it ended (`gone`: it no longer exists). `outcome` `finished` — it finished, so the joined job is done with that work and ends finished too (`job.finished`, its source told as for any finished job) — or `unjoined` — it failed, was cancelled, was rejected or is gone, so the joined job waits in the room again as anything else holds it.',
  'job.room_returned': 'A wait tag was added to the issue of an accepted job that has not started, as a sync read it (issue #3025 part 3): the job is no longer accepted and waits in the waiting room again, until the tag comes off or a person releases it. `label` is the wait tag, as the issue carries it.',
  'job.dependency_ended': 'An issue a job in the waiting room depends on (its text said `Depends on` or `Blocked by` it) ended, as the dependency pass read it (issue #3025; part 4: or it blocks the job\'s plan task in a kept work plan): `state` `ended` — the issue closed, or the pull request merged or closed —, or `not_found`, it cannot be read, and the job is flagged for a person. `dependency` is `owner/name#N`, `url` its link, `open` how many of the job\'s dependencies are still open. With none open the room lets the job go, unless something else holds it.',
  'job.dependencies_changed': 'A person accepted the new text of a job\'s item (issue #3552, `item.new_text_accepted`), and the issues it depends on changed: the hopper read them again from the new text and the kept work plans, as at intake. `added`: the ones it names now (`owner/name#N`), each open until the dependency pass reads it ended; `removed`: the ones it no longer names, which hold it no more. `open`: how many of its dependencies are open now. `returned`: the job was accepted and had not started, and an open one was added, so it waits in the waiting room again, as at a wait tag. One the watcher linked stays.',
  'waiting_room.changed': 'An admin set the user\'s waiting room (issue #3025, `POST /ui/api/waiting-room/settings`): `disposition`, what a job the queue gate would auto-accept does (`wait` in the room, or `auto-launch`); `waitLabels` and `hotLabels`, the label names of the wait tag and the hot tag; `dependencyHolds`, whether an open dependency holds a job; `overrides`, how many organisation, repository and source overrides there are; `order`, what orders the room after the room order (`priority` or `oldest`), and `priorityLevels`, how many priority levels there are (part 4; absent on an older event). `by` is who.',
  'waiting_room.signal_rules_changed': 'An admin set the user\'s Signal rules (issue #3164 part 4, `POST /ui/api/waiting-room/signal-rules`): `rules`, how many; `approve`, how many approve a signed webhook\'s pending Signal they match in place of a person (recorded on each as `source.request_auto_approved`, rule `signal-rule`); `hot`, how many give the job of a Signal they match the waiting room\'s hot fast path (a wait tag still wins). They apply at the next sync and to the next delivery. `by` is who. Never a rule\'s conditions.',
  'waiting_room.ordered': 'A person set the waiting room order (issue #3025, `POST /ui/api/waiting-room/order`): `jobIds`, the jobs in the room first, in this order; every other job in the room lost its place. A release takes a job out of the order. `by` is who: `waiting room watcher` when the watcher applied a reorder (issue #3026).',
  'waiting_room.watcher_changed': 'An admin set the waiting room watcher (issue #3026, `POST /ui/api/waiting-room/watcher/settings`): `level`, its autonomy level (`off`, `advisory`, `auto-promote` or `auto-reorder`); `sweepMinutes`, on events of a build before issue #3374 only, how often its timer started a run; `overrides`, how many organisation, repository and source levels there are; `sources`, how many job sources it gardens (0: every source); `quietHours`, whether quiet hours are set. `by` is who.',
  'waiting_room.watcher_acted': 'A run of the waiting room watcher sent an act, and the hopper judged it (issue #3026, the watcher trail): `kind` (`promote`, `reorder`, `link`, `flag`, `hold`, `join`, `skip`), `outcome` — `applied`, `suggested` for a person to confirm (the level or the quiet hours do not let it apply), or `skipped` with `why` (the job is not in the room, its source is not gardened, or something but the default disposition holds it: the watcher never promotes a job tagged to wait, flagged, blocked, held or under the queue gate\'s review) —, `trigger` (`event` with its `event` type, `sweep`, or `person`), the `level` in force and the run\'s `reason`. `jobIds` is a reorder\'s room order, `dependency` a link\'s `owner/name#N`, `into` the job a join\'s job joins (issue #3164 part 2). On the job it names, when it names one.',
  'waiting_room.watcher_act_settled': 'A person answered an act of the waiting room watcher (issue #3026): `how` `confirmed` — a suggestion is applied now — or `undone` — an applied act is reverted (a promotion only before its job starts), a suggestion dropped. `by` is who.',
  'waiting_room.watcher_run_started': 'The hopper started a run of the waiting room watcher (issue #3026 part 2): its look-only job (a direct query labelled `hopper:room-watcher`, accepted at once), on the run\'s job. A run starts only when what the watcher reads changed since the last run (issue #3374): `trigger` `event` with the `event` type that changed it (a new job, a merged pull request, a job that ended, a wait or hot tag, the room\'s or the watcher\'s setting, a dependency that ended, a person\'s order, hold, release or join), or `change` (it changed with no such event, as a sync read a title or a priority). `sweep`: the timer of a build before issue #3374, on its events only. `room`: how many jobs of the room it gardens; `atWork`: how many jobs were at work. `fingerprint`: the digest of what it read; `changed`: what changed since the last run, in words; `context`: what it read as a hash for each job of the room, each job at work and the setting, which the next check compares with.',
  'waiting_room.watcher_run_ended': 'A run of the waiting room watcher ended (issue #3026 part 2), on the run\'s job. `outcome` `recorded` — the acts of its answer\'s `watcher-acts` block were judged and kept (`acts`, each a `waiting_room.watcher_acted`) —, `unread` — its answer had no such block, no act and no explicit no-op (an empty block or a `no acts` line is `recorded`, issue #3419), with `error`: why its answer could not be read from its agent session (issue #3328: a pane\'s screen is never read for acts), else the start of what it said —, or `failed` with `error` (its job failed, was cancelled or is gone). `dropped`: the block\'s lines that were no act, or past the most a run sends. `context`, when the run applied an act (issue #3374): what it read, with each job its applied acts named as it is after them, so its own acts start no run.',
  'waiting_room.watcher_run_skipped': 'The waiting room watcher started no run (issue #3374): `events` events that may change what it reads happened since the last run or skip, the newest of type `event`, but what it reads is the same as what the last run read (`fingerprint`). The room log counts these.',
} as const;

/** Its examples (examples.ts). */
export const WAITING_ROOM_EVENT_EXAMPLES = {
  'job.room_released': { by: 'Pat', reason: 'waiting room: blocked on octo/app#12' },
  'job.room_held': { by: 'Pat' },
  'job.room_joined': { by: 'Pat', into: '7d3c1e52-0000-4000-8000-000000000001', reason: 'the same incident' },
  'job.room_unjoined': { by: 'Pat', into: '7d3c1e52-0000-4000-8000-000000000001' },
  'job.room_join_ended': { into: '7d3c1e52-0000-4000-8000-000000000001', status: 'finished', outcome: 'finished' },
  'job.room_returned': { label: 'hopper:wait' },
  'job.dependency_ended': { dependency: 'octo/app#12', url: 'https://github.com/octo/app/issues/12', state: 'ended', open: 0 },
  'job.dependencies_changed': { added: ['octo/app#14'], removed: ['octo/app#12'], open: 1, returned: false },
  'waiting_room.changed': { by: 'Pat', disposition: 'wait', waitLabels: ['hopper:wait', 'wait'], hotLabels: ['hopper:hot', 'hot'], dependencyHolds: true, overrides: 1, order: 'priority', priorityLevels: 3 },
  'waiting_room.signal_rules_changed': { by: 'Pat', rules: 2, approve: 1, hot: 1 },
  'waiting_room.ordered': { by: 'Pat', jobIds: ['7d3c1e52-0000-4000-8000-000000000002', '7d3c1e52-0000-4000-8000-000000000001'] },
  'waiting_room.watcher_changed': { by: 'Pat', level: 'advisory', overrides: 1, sources: 0, quietHours: false },
  'waiting_room.watcher_acted': { actId: '3c1e52aa-0000-4000-8000-000000000001', runId: '3c1e52aa-0000-4000-8000-000000000000', kind: 'link', outcome: 'suggested', trigger: 'event', event: 'job.queued', level: 'advisory', reason: 'octo/app#31 builds on the schema octo/app#30 adds', why: 'advisory only suggests it', dependency: 'octo/app#30' },
  'waiting_room.watcher_act_settled': { actId: '3c1e52aa-0000-4000-8000-000000000001', kind: 'link', how: 'confirmed', by: 'Pat' },
  'waiting_room.watcher_run_started': { trigger: 'event', event: 'job.dependency_ended', room: 4, atWork: 2, fingerprint: '3f9a0c1d2b7e', changed: ['changed in the room: octo/app#31'], context: { room: { '7d3c1e52-0000-4000-8000-000000000001': '9b1c4e0a7d22' }, atWork: {}, settings: 'a40c9e1f0b3d', ready: true } },
  'waiting_room.watcher_run_ended': { outcome: 'recorded', acts: 3, dropped: 0 },
  'waiting_room.watcher_run_skipped': { event: 'job.finished', events: 2, fingerprint: '3f9a0c1d2b7e' },
} as const;
