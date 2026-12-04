// Conductors (issue #3177, design.md "Conductors"): standing roles of the hopper, each parked between short, look-only turns.
// Anyone reads them and a conductor's trail; an admin makes, changes and removes one; a person wakes one that is on (operator,
// a box action: it starts a turn's job). Kept in the database.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

export const conductorBody = z.strictObject({
  name: z.string().min(1).max(100),
  role: z.string().min(1).max(200),
  goal: z.string().min(1).max(4000),
  enabled: z.boolean(),
  heartbeatMinutes: z.number(),
  wakeOn: z.array(z.string().min(1).max(100)),
  wakeOnEvent: z.boolean(),
  wakeGapMinutes: z.number(),
  harness: z.string().min(1).max(100).optional(),
  model: z.string().min(1).max(200).optional(),
  maxWorkers: z.number().optional(),
  workerRepos: z.array(z.string().min(1).max(200)).optional(),
  workerWaitHours: z.number().optional(),
  wakeOnSignals: z.array(z.string().min(1).max(300)).optional(),
  wakeOnMonitors: z.array(z.string().min(1).max(300)).optional(),
  monitorEveryMinutes: z.number().optional(),
  memory: z.boolean().optional(),
});
export const trailQuery = z.strictObject({ limit: z.coerce.number().int().min(1).max(500).optional() });

const CONDUCTOR = 'Each conductor `{ id, name, role, goal, enabled, heartbeatMinutes, wakeOn, wakeOnEvent, wakeGapMinutes, harness?, model?, maxWorkers?, workerRepos?, workerWaitHours?, wakeOnSignals?, wakeOnMonitors?, monitorEveryMinutes?, memory?, createdBy, createdAt, updatedAt, enabledAt?, lastTurn?, lastHeartbeatAt?, wakeAsked?, workers?, monitorMarks?, monitorsReadAt?, monitorChanges?, monitorProblems? }`: `lastTurn` `{ jobId, trigger: heartbeat | event | person | workers | signal | monitor, startedAt, endedAt? }` (no `endedAt` while its turn is at work); `wakeAsked` `{ by, at }`, a person\'s wake its next check takes; `workers` (part 3), its worker jobs at work and those ended that no turn told it of yet, each `{ jobId, title, repo?, turnJobId, startedAt, waitUntil, endedAt?, outcome?, result?, overdueAt?, reportedAt? }`; part 5, `monitorMarks`, the fingerprint the hopper keeps of each object it watches, by its key, `monitorsReadAt`, when it last read them, `monitorChanges`, the meaningful changes no turn took yet, and `monitorProblems`, why an object could not be read, by its key.';
const SETTING = '`name` (unique, no spaces at its ends), `role` and `goal` (what its turns work toward); `enabled` (a conductor is off until a person turns it on); `heartbeatMinutes`, how often it looks when nothing woke it (5 to 10080; the usual 60); `wakeOn`, the event types that are a change for it (at most 50, never a `conductor.` event); `wakeOnEvent`, whether a change wakes it as it comes (else it waits for the heartbeat); `wakeGapMinutes`, the least time between the starts of two turns a change started (1 to 1440; the usual 5); `harness` and `model`, what its turns use (absent: the routing\'s); part 3, delegated workers: `maxWorkers`, how many worker jobs it may have at work at once (0 to 5; absent: 0, it delegates nothing), `workerRepos`, the repositories (`owner/name`, at most 20) a worker may open a pull request on, `workerWaitHours`, how long it waits on a worker before the worker is overdue (1 to 168; absent: 24); part 4, `wakeOnSignals`, the Signal links it watches (at most 20), each `kind:ref` or `kind:*` (any of a kind, never `repo:*`): a Signal received since its last turn that names one, and that none of its own jobs made, is a change for it, and its turn names the Signal (`trigger: signal`, `event` the link); part 5, `wakeOnMonitors`, the objects it watches (at most 20), each `pr owner/name#N`, `issue owner/name#N`, `branch owner/name@<branch>` (the checks of its tip) or `deployment owner/name@<environment>`, read with the user\'s own GitHub connection at most every `monitorEveryMinutes` (1 to 1440; absent: 5) as a wake-on-change monitor reads them: only a meaningful change is a change for it (`trigger: monitor`, `event` the object), the first read only observes, and the same state never wakes it twice; part 6, `memory` (absent: on), whether it keeps its own memory store: its turns learn into it from the `HOPPER_MEMORY` lines of their answers (staged and promoted as any job\'s entry, under the key `conductor:<id>` in the repository memory), and only its own turns are told its entries, never another job, another conductor or its workers. A turn asks for a worker on a `HOPPER_DELEGATE {"title", "brief", "repo"?}` line of its answer; the worker is an ordinary direct job through the queue gate, stamped as made by the turn\'s job. A heartbeat that sees no change records `conductor.heartbeat` and starts nothing. Recorded as `conductor.saved`. 400: a setting out of range, an unknown event type, a `conductor.` event, a Signal link that is none, or an object to watch that is none.';

export const CONDUCTOR_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/conductors', tag: 'Jobs', summary: 'The conductors', description: `Issue #3177: every standing conductor, by name. ${CONDUCTOR}`, returns: '`{ conductors }`' },
  { method: 'get', path: '/api/conductors/:id', tag: 'Jobs', summary: 'A conductor and its trail', description: `Issue #3177: the conductor, and \`trail\`, its events newest first (at most \`limit\`, default 100), each \`{ type, at, jobId?, data }\`: \`conductor.saved\`, \`conductor.wake_asked\`, \`conductor.heartbeat\` (a quiet heartbeat), \`conductor.turn_started\` and \`conductor.turn_ended\` (with the turn's report), the turns' on their jobs. 404: no such conductor. ${CONDUCTOR}`, query: trailQuery, returns: '`{ conductor, trail }`', errors: [400, 404] },
  { method: 'post', path: '/ui/api/conductors', tag: 'Jobs', summary: 'Make a conductor', description: `Issue #3177: a new standing conductor. ${SETTING} 409: another conductor has its name.`, role: 'admin', body: conductorBody, returns: 'the conductor', errors: [400, 409] },
  { method: 'post', path: '/ui/api/conductors/:id', tag: 'Jobs', summary: 'Change a conductor', description: `Issue #3177: the whole setting; where it stands (its last turn, its heartbeat) stays. Turned on now, a change before now wakes nothing. ${SETTING} 404: no such conductor. 409: another conductor has its name.`, role: 'admin', body: conductorBody, returns: 'the conductor', errors: [400, 404, 409] },
  { method: 'post', path: '/ui/api/conductors/:id/remove', tag: 'Jobs', summary: 'Remove a conductor', description: 'Issue #3177: the conductor is gone; a turn at work ends as its job does, and no turn starts after. `conductor.removed`. 404: no such conductor.', role: 'admin', returns: '`{ removed: true }`', errors: [404] },
  { method: 'post', path: '/ui/api/conductors/:id/wake', tag: 'Jobs', summary: 'Wake a conductor', description: 'Issue #3177: its next check starts a turn (`trigger: person`), whatever changed and within the wake gap, once no turn of it is at work. `conductor.wake_asked`. A box action: it starts a job. 404: no such conductor. 409: it is off.', role: 'operator', returns: 'the conductor', errors: [404, 409] },
];

const byOf = (req: FastifyRequest, what: string): string => {
  const s = signedInOf(req);
  if (!s) throw new HttpError(401, `sign in to ${what}`);
  return personOf(s);
};

export function registerConductorRoutes(app: FastifyInstance, o: { operator: Guard; admin: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
  app.get('/api/conductors', async (req) => o.tenant(req).engine.conductorsView());
  app.get<{ Params: { id: string } }>('/api/conductors/:id', async (req) => o.tenant(req).engine.conductorView(req.params.id, parseWith(trailQuery, req.query).limit));
  app.post('/ui/api/conductors', o.admin, async (req) => {
    const by = byOf(req, 'make a conductor');
    return o.tenant(req).engine.saveConductor(parseWith(conductorBody, req.body), by);
  });
  app.post<{ Params: { id: string } }>('/ui/api/conductors/:id', o.admin, async (req) => {
    const by = byOf(req, 'change a conductor');
    return o.tenant(req).engine.saveConductor(parseWith(conductorBody, req.body), by, req.params.id);
  });
  app.post<{ Params: { id: string } }>('/ui/api/conductors/:id/remove', o.admin, async (req) => {
    o.tenant(req).engine.removeConductor(req.params.id, byOf(req, 'remove a conductor'));
    return { removed: true };
  });
  app.post<{ Params: { id: string } }>('/ui/api/conductors/:id/wake', o.operator, async (req) => o.tenant(req).engine.wakeConductor(req.params.id, byOf(req, 'wake a conductor')));
}
