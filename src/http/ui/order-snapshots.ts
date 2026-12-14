// The room's ordering snapshots (issue #3374 part 2, design.md "Ordering snapshots"): read only. The waiting room watcher's
// check keeps a snapshot each time the room's context changed; these routes answer the newest, one by its version, the
// history, and one job's place across it.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { headOf, jobPlaces } from '../../domain/room-order.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { TenantParts } from '../tenants.ts';

export const orderSnapshotsQuery = z.strictObject({
  jobId: z.string().min(1).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), before: z.coerce.number().int().min(1).optional(),
});

const SNAPSHOT = 'A snapshot `{ version, at, fingerprint, order, cause?, changed, context, jobs }`: `version` counts up from 1; `fingerprint`, the digest of `context` (a short hash of each job of the room and of the room order setting) that produced it; `order`, the room order setting then (`priority` or `oldest`); `cause` `{ event, jobId?, by? }`, the newest event since the snapshot before that may change the room (absent: a change that came with no event, such as a sync that read a new priority); `changed`, what changed since the snapshot before, in words; `jobs`, the room in its order, each `{ jobId, position, title?, repo?, number?, priority, level?, kind, reasons, from?, changed? }` — `position` from 1, `reasons` `[{ code, text }]` (`code` `room-order`, `priority`, `age`, then what holds it: `held`, `wait-tag`, `flagged`, `blocked`, `default`, `review`, and `joined`), `from` its position in the snapshot before (absent: it was not in the room), `changed` true when its own context changed.';

export const ORDER_SNAPSHOT_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/waiting-room/order-snapshots', tag: 'Jobs', summary: 'The history of the room order', description: `Issue #3374 part 2: the ordering snapshots, newest first, at most \`limit\` (default 50), before the version \`before\` when given. A new snapshot is kept only when the room's context changed. \`snapshots\`: each one's head \`{ version, at, fingerprint, order, cause?, changed, jobs }\` (\`jobs\`, how many). With \`jobId\`, also \`places\`: that job in each of them, \`{ version, at, place?, cause?, changed }\` (\`place\` absent where it was not in the room). ${SNAPSHOT}`, query: orderSnapshotsQuery, returns: '`{ snapshots, places? }`', errors: [400] },
  { method: 'get', path: '/api/waiting-room/order-snapshots/:version', tag: 'Jobs', summary: 'One snapshot of the room order', description: `Issue #3374 part 2: the snapshot of that version, or \`latest\`, the current one. 404: no such snapshot (none is kept yet). ${SNAPSHOT}`, returns: '`{ snapshot }`', errors: [404] },
];

export function registerOrderSnapshotRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => TenantParts }): void {
  app.get('/api/waiting-room/order-snapshots', async (req) => {
    const q = parseWith(orderSnapshotsQuery, req.query);
    const list = o.tenant(req).store.orderSnapshots.list({ limit: q.limit ?? 50, ...(q.before !== undefined ? { before: q.before } : {}) });
    return { snapshots: list.map(headOf), ...(q.jobId ? { places: jobPlaces(list, q.jobId) } : {}) };
  });
  app.get<{ Params: { version: string } }>('/api/waiting-room/order-snapshots/:version', async (req) => {
    const { store } = o.tenant(req);
    const v = req.params.version;
    const snapshot = v === 'latest' ? store.orderSnapshots.latest() : /^\d+$/.test(v) ? store.orderSnapshots.get(Number(v)) : undefined;
    if (!snapshot) throw new HttpError(404, v === 'latest' ? 'no snapshot of the room order is kept yet' : `no snapshot of the room order of version ${v}`);
    return { snapshot };
  });
}
