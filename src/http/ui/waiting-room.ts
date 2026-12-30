// The waiting room (issue #3025, design.md "The waiting room"): the hopper's pre-queue. The read lists every job in it, with
// why it waits; a person releases jobs onto the active queue or holds waiting ones back (operator), and an admin sets the
// room's disposition, its wait and hot label names, the dependency holds and the overrides. Kept in the database.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { DEFAULT_WAITING_ROOM, ROOM_DISPOSITIONS, ROOM_ORDERS, ROOM_SCOPES, waitingRoomProblem, type WaitingRoomSettings } from '../../domain/waiting-room.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';
import { registerRoomWatcherRoutes, ROOM_WATCHER_OPERATIONS } from './room-watcher.ts';
import { registerSignalRoutes, SIGNAL_OPERATIONS } from './signals.ts';
import { ORDER_SNAPSHOT_OPERATIONS, registerOrderSnapshotRoutes } from './order-snapshots.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

const labels = z.array(z.string().min(1).max(50)).max(20);
export const waitingRoomBody = z.strictObject({
  disposition: z.enum(ROOM_DISPOSITIONS),
  waitLabels: labels,
  hotLabels: labels,
  dependencyHolds: z.boolean(),
  overrides: z.array(z.strictObject({
    scope: z.enum(ROOM_SCOPES), name: z.string().min(1).max(200),
    disposition: z.enum(ROOM_DISPOSITIONS).optional(), waitLabels: labels.optional(), hotLabels: labels.optional(),
  })).max(500),
  order: z.enum(ROOM_ORDERS).optional(),
  priorityLevels: z.array(z.strictObject({ name: z.string().max(50), min: z.number() })).max(20).optional(),
});
export const roomJobsBody = z.strictObject({
  jobIds: z.array(z.string().min(1)).min(1).max(500).refine((ids) => new Set(ids).size === ids.length, 'a job is named twice'),
});
/** A person's join (issue #3164 part 5): these jobs join the job `into`, which is not one of them. */
export const roomJoinBody = roomJobsBody.extend({ into: z.string().min(1), reason: z.string().max(500).optional() })
  .refine((b) => !b.jobIds.includes(b.into), 'a job does not join itself');

const VIEW = '`settings` (the room now: the setting, else `defaults`), `defaults`, `gate` (the queue gate\'s mode) and `jobs`: each waiting job not accepted, the room order first (`roomRank`), then highest priority, then oldest (or oldest alone when the `order` of the setting is `oldest`) — `jobId`, `title`, `url`, `repo`, `number`, `source`, `priority`, `queuedAt`, `kind` (`held` by a person, `wait-tag`, `flagged` for a person: a dependency cannot be read or the dependencies make a cycle, `blocked` on an open dependency, `default`: the disposition is `wait`, or `review`: the queue gate, not the room, holds it), `reason` (the words its hold reason shows), `ready` (false while it is `blocked` or `flagged`), `on` (the dependencies that hold it, `owner/name#N`), `dependsOn` (each dependency its text named, or a blocker of its plan task in a kept work plan, with its `state`: `open`, `ended` or `not_found`) `level` (its priority level, absent below every level), `joinedInto` (issue #3164: the job it is joined into, by the watcher or a person; absent while it is not joined) and `lastAct` (issue #3026: the newest act of the waiting room watcher that names it, its own or a reorder\'s, as `GET /api/waiting-room/watcher` answers an act; absent when none does).';

export const WAITING_ROOM_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/waiting-room', tag: 'Jobs', summary: 'The waiting room', description: `Issue #3025: the hopper's pre-queue. A job the queue gate would auto-accept waits here, unaccepted and with no lane, while a person holds it, it carries the wait tag, an issue it depends on is open (\`Depends on #N\`, \`Blocked by owner/name#N\` in its text), or the disposition is \`wait\` and it carries no hot tag. ${VIEW}`, returns: '`{ settings, defaults, gate, jobs }`' },
  { method: 'post', path: '/ui/api/waiting-room/release', tag: 'Jobs', summary: 'Release jobs from the waiting room', description: 'Issue #3025: each job is accepted by the user (`job.accepted { by: user }`) and may take a lane, whatever held it — a wait tag, a flag, the default — but an open dependency (issue #3555): a job one holds stays in the room, released, blocked on it, and is accepted when it ends; a dependency that flagged the job (closed with no merged change, unreadable, on a cycle) is overridden. Recorded as `job.room_released`, with what held it and `blockedOn`. 404: a job is unknown. 409: a job is not in the waiting room (not waiting, or accepted already); then none is released.', role: 'operator', body: roomJobsBody, returns: '`{ jobs: Job[] }`', errors: [400, 404, 409] },
  { method: 'post', path: '/ui/api/waiting-room/hold', tag: 'Jobs', summary: 'Hold jobs in the waiting room', description: 'Issue #3025: each waiting job that has not started goes back into the room (no longer accepted, its place in the user order gone) and stays there until a person releases it; recorded as `job.room_held`. 404: a job is unknown. 409: a job is not waiting, or it has started (it ran before, or resumes with an answer); then none is held.', role: 'operator', body: roomJobsBody, returns: '`{ jobs: Job[] }`', errors: [400, 404, 409] },
  { method: 'post', path: '/ui/api/waiting-room/order', tag: 'Jobs', summary: 'Order the waiting room', description: 'Issue #3025: the room order. These jobs in the room come first, in this order, whatever their priority; every other job in the room loses its place and comes after them, highest priority first, then oldest (oldest alone when the `order` of the setting is `oldest`). It orders the room only: no job is accepted, and none may take a lane. A release takes a job out of the order. Recorded as `waiting_room.ordered`. 404: a job is unknown. 409: a job is not in the waiting room; then nothing changes.', role: 'operator', body: roomJobsBody, returns: '`{ jobs: Job[] }`', errors: [400, 404, 409] },
  { method: 'post', path: '/ui/api/waiting-room/join', tag: 'Jobs', summary: 'Join jobs into another job', description: 'Issue #3164 part 5: a person joins related jobs into one work item. Each job in the room joins the job `into` — in the room or at work, and not one of them —: it waits held in the room (`joinedInto`, "joined into job … by …"), and does not run as a job of its own until a person releases it or unjoins it. `reason`: why, shown in its hold reason. No chains: `into` must not itself be joined, and a job that others are joined into joins nothing. Recorded as `job.room_joined` on each job. 400: `into` is one of the jobs. 404: a job is unknown. 409: a job is not in the waiting room, or one of the rules above; then none is joined.', role: 'operator', body: roomJoinBody, returns: '`{ jobs: Job[] }`', errors: [400, 404, 409] },
  { method: 'post', path: '/ui/api/waiting-room/unjoin', tag: 'Jobs', summary: 'Unjoin jobs in the waiting room', description: 'Issue #3164 part 5: each job ends its join, a person\'s or the watcher\'s, and waits in the room again as anything else holds it (the default, a tag, a dependency). Recorded as `job.room_unjoined` on each job, with the job it was joined into. 404: a job is unknown. 409: a job is not joined into another job in the waiting room; then none is unjoined.', role: 'operator', body: roomJobsBody, returns: '`{ jobs: Job[] }`', errors: [400, 404, 409] },
  ...ROOM_WATCHER_OPERATIONS,
  ...ORDER_SNAPSHOT_OPERATIONS,
  ...SIGNAL_OPERATIONS,
  { method: 'post', path: '/ui/api/waiting-room/settings', tag: 'Jobs', summary: 'Set the waiting room', description: `Issue #3025: the whole setting. \`disposition\`: what a job the queue gate would auto-accept does, \`wait\` in the room (the default) or \`auto-launch\` onto the queue; \`waitLabels\`, the wait tag's names (default \`hopper:wait\`, \`wait\`); \`hotLabels\`, the hot tag's (default \`hopper:hot\`, \`hot\`); \`dependencyHolds\`, whether an open dependency holds a job (default on); \`overrides\`, each \`{ scope, name, disposition?, waitLabels?, hotLabels? }\` for an organisation (\`org\`, the repositories' owner), a repository (\`repo\`, \`owner/name\`) or a job source (\`source\`, by its name) — a source's wins over a repository's, which wins over its organisation's; \`order\`, what orders the room after the room order, \`priority\` (the default: highest first, then oldest) or \`oldest\`; \`priorityLevels\`, each \`{ name, min }\`: a job is of the level with the highest \`min\` (a whole number, 0 to 100) at or below its priority (default \`high\` 75, \`normal\` 25, \`low\` 0). An absent \`order\` or \`priorityLevels\` is the default. A change applies at the next Decision; a job that runs already is not touched. 400: a label with spaces at its ends, two overrides of one scope and name, or a priority level with no name, a name or a \`min\` of another level, or a \`min\` out of 0 to 100. Recorded as \`waiting_room.changed\`. ${VIEW}`, role: 'admin', body: waitingRoomBody, returns: '`{ settings }`', errors: [400] },
];

const byOf = (req: FastifyRequest, what: string): string => {
  const s = signedInOf(req);
  if (!s) throw new HttpError(401, `sign in to ${what}`);
  return personOf(s);
};

export function registerWaitingRoomRoutes(app: FastifyInstance, o: { operator: Guard; admin: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
  app.get('/api/waiting-room', async (req) => o.tenant(req).engine.waitingRoomView());
  app.post('/ui/api/waiting-room/release', o.operator, async (req) => {
    const by = byOf(req, 'release jobs from the waiting room');
    return { jobs: o.tenant(req).engine.releaseFromRoom(parseWith(roomJobsBody, req.body).jobIds, by) };
  });
  app.post('/ui/api/waiting-room/hold', o.operator, async (req) => {
    const by = byOf(req, 'hold jobs in the waiting room');
    return { jobs: o.tenant(req).engine.holdInRoom(parseWith(roomJobsBody, req.body).jobIds, by) };
  });
  app.post('/ui/api/waiting-room/order', o.operator, async (req) => {
    const by = byOf(req, 'order the waiting room');
    return { jobs: o.tenant(req).engine.orderRoom(parseWith(roomJobsBody, req.body).jobIds, by) };
  });
  app.post('/ui/api/waiting-room/join', o.operator, async (req) => {
    const by = byOf(req, 'join jobs in the waiting room');
    const body = parseWith(roomJoinBody, req.body);
    return { jobs: o.tenant(req).engine.joinInRoom(body.jobIds, body.into, body.reason ?? '', by) };
  });
  app.post('/ui/api/waiting-room/unjoin', o.operator, async (req) => {
    const by = byOf(req, 'unjoin jobs in the waiting room');
    return { jobs: o.tenant(req).engine.unjoinInRoom(parseWith(roomJobsBody, req.body).jobIds, by) };
  });
  app.post('/ui/api/waiting-room/settings', o.admin, async (req) => {
    const by = byOf(req, 'set the waiting room');
    const body = parseWith(waitingRoomBody, req.body);
    const room: WaitingRoomSettings = { ...body, order: body.order ?? DEFAULT_WAITING_ROOM.order, priorityLevels: body.priorityLevels ?? DEFAULT_WAITING_ROOM.priorityLevels };
    const problem = waitingRoomProblem(room);
    if (problem) throw new HttpError(400, problem);
    return { settings: o.tenant(req).engine.setWaitingRoom(room, by) };
  });
  registerRoomWatcherRoutes(app, { ...o, by: byOf });
  registerOrderSnapshotRoutes(app, o);
  registerSignalRoutes(app, { ...o, by: byOf });
}
