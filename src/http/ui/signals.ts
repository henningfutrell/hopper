// Signals (issue #3164, design.md "Signals"): the read of the durable intake records, and the groups of Signals that share an
// entity link. Read only: a Signal is recorded at intake, never through a route.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parseSignalLink } from '../../domain/signals.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { TenantParts } from '../tenants.ts';

export const signalsQuery = z.strictObject({ link: z.string().min(3).max(300).optional(), limit: z.coerce.number().int().min(1).max(500).optional() });

export const SIGNAL_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/waiting-room/signals', tag: 'Jobs', summary: 'The Signals', description: 'Issue #3164: each Signal, the durable intake record of a work trigger — today each item a job source offered —, kept once per dedupe key (`key`, the item\'s key), newest first, at most `limit` (default 100); with `link` (`kind:ref`, e.g. `pull-request:owner/name#9`), only those that name that entity. Each `{ id, key, sourceType, source, summary, url?, links, payload, provenance, trust, priority, hot, wait, receivedAt, jobIds }`: `links`, each `{ kind: repo | issue | pull-request | merge-request | service | thread | incident, ref }`; `trust` `trusted`, `approved`, `pending` (its source judges origins and has not yet) or `unjudged`; `hot` and `wait`, whether it carries the waiting room\'s hot or wait tag; `jobIds`, each job it made, oldest first. `groups`: Signal correlation, each `{ link, signalIds }`, the Signals read that share an entity link other than a repository. Not `SourceSignal`, a job source\'s cancel or finish of a job taken. 400: a `link` of no known kind.', query: signalsQuery, returns: '`{ signals, groups }`', errors: [400] },
];

export function registerSignalRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => TenantParts }): void {
  app.get('/api/waiting-room/signals', async (req) => {
    const q = parseWith(signalsQuery, req.query);
    const link = q.link === undefined ? undefined : parseSignalLink(q.link);
    if (q.link !== undefined && !link) throw new HttpError(400, 'link: kind:ref, the kind one of repo, issue, pull-request, merge-request, service, thread, incident');
    return o.tenant(req).engine.signalsView({ ...(link ? { link } : {}), ...(q.limit ? { limit: q.limit } : {}) });
  });
}
