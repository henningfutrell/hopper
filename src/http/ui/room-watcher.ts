// The waiting room watcher (issue #3026, design.md "The waiting room watcher"): its settings and its trail. A run sends its acts
// (operator), the hopper judges each against the autonomy level and the room, and a person confirms or undoes an act. An admin
// sets the level, the overrides, the sources it gardens, its harness and model, and its quiet hours. Kept in the database.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ROOM_SCOPES } from '../../domain/waiting-room.ts';
import { roomWatcherProblem, WATCHER_ACT_KINDS, WATCHER_LEVELS, WATCHER_TRIGGERS, type RoomWatcherSettings } from '../../domain/room-watcher.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { TenantParts } from '../tenants.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

export const roomWatcherBody = z.strictObject({
  level: z.enum(WATCHER_LEVELS),
  overrides: z.array(z.strictObject({ scope: z.enum(ROOM_SCOPES), name: z.string().min(1).max(200), level: z.enum(WATCHER_LEVELS) })).max(500),
  sources: z.array(z.string().min(1).max(200)).max(100),
  harness: z.string().min(1).max(100).optional(),
  model: z.string().min(1).max(200).optional(),
  quietHours: z.strictObject({ from: z.string(), to: z.string() }).optional(),
});
export const watcherRunBody = z.strictObject({
  trigger: z.enum(WATCHER_TRIGGERS),
  event: z.string().min(1).max(100).optional(),
  acts: z.array(z.strictObject({
    kind: z.enum(WATCHER_ACT_KINDS), reason: z.string().min(1).max(2000), jobId: z.string().min(1).optional(),
    jobIds: z.array(z.string().min(1)).max(500).optional(), dependency: z.string().max(300).optional(), into: z.string().min(1).max(200).optional(),
  })).min(1).max(200),
});
export const watcherQuery = z.strictObject({ jobId: z.string().min(1).optional(), limit: z.coerce.number().int().min(1).max(500).optional() });

const ACT = 'Each act `{ id, runId, at, trigger, event?, level, kind, reason, jobId?, jobIds?, dependency?, into?, outcome, why?, settled? }`: `outcome` `applied`, `suggested` (a person confirms it) or `skipped` (`why`); `settled` `{ how: confirmed | undone, by, at }` once a person answered it.';

export const ROOM_WATCHER_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/waiting-room/watcher', tag: 'Jobs', summary: 'The waiting room watcher and its trail', description: `Issue #3026: \`settings\` (the setting, else \`defaults\`), \`defaults\` and \`acts\`, the watcher trail, newest first: every act, or with \`jobId\` the acts that name that job (its own, or a reorder that lists it); at most \`limit\` (default 100); and \`runs\`, the newest 20 watcher runs for the room log (part 3), newest first, each \`{ jobId, startedAt, trigger, event?, room, atWork, fingerprint?, changed?, ended? }\` (\`trigger\` \`event\` with the \`event\` that changed what it reads, or \`change\`; \`fingerprint\`, the digest of what it read, and \`changed\`, what changed since the last run, issue #3374; \`ended\` \`{ at, outcome: recorded | unread | failed, acts, dropped, error? }\`, absent while it is at work); and \`skipped\` \`{ sinceLastRun, lastDay }\`, the runs it did not start because nothing it reads changed (issue #3374). ${ACT}`, query: watcherQuery, returns: '`{ settings, defaults, acts, runs, skipped }`', errors: [400] },
  { method: 'post', path: '/ui/api/waiting-room/watcher/runs', tag: 'Jobs', summary: 'Send a run of the waiting room watcher', description: `Issue #3026: one run's acts, judged in the order sent, in one transaction. Each \`{ kind, reason, jobId?, jobIds?, dependency?, into? }\`: \`promote\` a job in the room onto the active queue (accepted \`by: watcher\`, \`job.room_released { by: waiting room watcher }\`), \`reorder\` the room (\`jobIds\`, the room order), \`link\` a dependency (\`dependency\`, \`owner/name#N\`: a dependency hold, read by the dependency pass), \`flag\` a job for a person or \`hold\` it in the room, \`join\` a job into the job \`into\` (issue #3164 part 2: related triggers are one work item; the joined job waits held in the room; \`into\` must be in the room or at work and not itself joined), or \`skip\` it. The autonomy level that applies to the job (the setting, then its organisation's, repository's or source's override; a reorder takes the least of its jobs') decides: \`advisory\` suggests each act; \`auto-promote\` applies promotions, flags and holds; \`auto-reorder\` applies every act (a join only there); \`off\` skips it. A promotion is applied only for a job nothing but the default disposition holds — never one tagged to wait, flagged, blocked, held or under the queue gate's review — and in quiet hours it is suggested. An act on a job not in the room, or of a source the watcher does not garden, is skipped. Each is \`waiting_room.watcher_acted\`. 400: an act lacks its job, its jobs, its dependency or the job it joins, or a job joins itself. Answers the acts as kept. ${ACT}`, role: 'operator', body: watcherRunBody, returns: '`{ acts }`', errors: [400] },
  { method: 'post', path: '/ui/api/waiting-room/watcher/acts/:id/confirm', tag: 'Jobs', summary: 'Confirm an act of the waiting room watcher', description: 'Issue #3026: a suggestion is applied now, as a person\'s act, whatever the level — still never a promotion of a job something but the default disposition holds; an applied act is marked confirmed. `waiting_room.watcher_act_settled { how: confirmed }`. 404: no such act. 409: it was skipped or answered already, or it cannot apply now (its job left the room).', role: 'operator', returns: 'the act', errors: [404, 409] },
  { method: 'post', path: '/ui/api/waiting-room/watcher/acts/:id/undo', tag: 'Jobs', summary: 'Undo an act of the waiting room watcher', description: 'Issue #3026: an applied act is reverted — a promoted job goes back into the room (only before it starts), a reorder\'s room order is put back, a linked dependency taken off, a flag, a hold or a join lifted —; a suggestion is dropped. `waiting_room.watcher_act_settled { how: undone }`. 404: no such act. 409: it was skipped or answered already, or its job has started.', role: 'operator', returns: 'the act', errors: [404, 409] },
  { method: 'post', path: '/ui/api/waiting-room/watcher/settings', tag: 'Jobs', summary: 'Set the waiting room watcher', description: 'Issue #3026: the whole setting. `level`: `off`, `advisory` (the default: it only suggests), `auto-promote` (it also promotes ready jobs, and flags and holds) or `auto-reorder` (it also reorders the room, links dependencies and joins related jobs, issue #3164 part 2); No timer starts a run: a run starts only when what the watcher reads changed (issue #3374). `overrides`, each `{ scope: org | repo | source, name, level }` — a source\'s wins over a repository\'s, which wins over its organisation\'s; `sources`, the job sources it gardens (empty: every source); `harness` and `model`, what its runs use (absent: the routing\'s); `quietHours`, `{ from, to }` as `HH:MM` UTC, when it promotes nothing but only suggests. 400: quiet hours not `HH:MM` or of no length, or two overrides of one scope and name. `waiting_room.watcher_changed`.', role: 'admin', body: roomWatcherBody, returns: '`{ settings }`', errors: [400] },
];

export function registerRoomWatcherRoutes(app: FastifyInstance, o: { operator: Guard; admin: Guard; tenant: (req: FastifyRequest) => TenantParts; by: (req: FastifyRequest, what: string) => string }): void {
  app.get('/api/waiting-room/watcher', async (req) => o.tenant(req).engine.roomWatcherView(parseWith(watcherQuery, req.query)));
  app.post('/ui/api/waiting-room/watcher/runs', o.operator, async (req) => {
    const by = o.by(req, 'send a run of the waiting room watcher');
    return { acts: o.tenant(req).engine.recordWatcherRun(parseWith(watcherRunBody, req.body), by) };
  });
  app.post<{ Params: { id: string } }>('/ui/api/waiting-room/watcher/acts/:id/confirm', o.operator, async (req) => o.tenant(req).engine.confirmWatcherAct(req.params.id, o.by(req, 'confirm an act of the watcher')));
  app.post<{ Params: { id: string } }>('/ui/api/waiting-room/watcher/acts/:id/undo', o.operator, async (req) => o.tenant(req).engine.undoWatcherAct(req.params.id, o.by(req, 'undo an act of the watcher')));
  app.post('/ui/api/waiting-room/watcher/settings', o.admin, async (req) => {
    const by = o.by(req, 'set the waiting room watcher');
    const watcher: RoomWatcherSettings = parseWith(roomWatcherBody, req.body);
    const problem = roomWatcherProblem(watcher);
    if (problem) throw new HttpError(400, problem);
    return { settings: o.tenant(req).engine.setRoomWatcher(watcher, by) };
  });
}
