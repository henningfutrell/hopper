// Read-only triage (issue #3176 part 3, design.md "Read-only triage"): a person asks the hopper to summarize and rank a job
// source's request cards — untrusted issues and Signals that wait in Intake — with the tool-less step, and reads the ranked
// answers. No job starts, nothing is approved, nothing is written to GitHub. Least role to ask: operator.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { TRIAGE_ASK_MAX } from '../../domain/triage.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { TenantParts } from '../tenants.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

const SOURCE = z.string().min(1).max(200);
export const triageBody = z.strictObject({ source: SOURCE, keys: z.array(z.string().min(1).max(2000)).min(1).max(TRIAGE_ASK_MAX).optional() });
const viewQuery = z.strictObject({ source: SOURCE.optional() });

const ENTRY = 'Each entry: `source` and `key` (the card), `hash` (its text\'s request hash), `title`, `repo` when it has one, `at`, and the tool-less step\'s `summary`, `flags` (what it left out, a few words each), `rank` (`critical`, `high`, `medium` or `low`), `reason` and `model` when the CLI said it — or `error`, why the step failed.';

export const TRIAGE_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/triage', tag: 'Jobs', summary: 'The triage of request cards', description: `Issue #3176 part 3: the read-only triage of each request card the job sources list now (of \`source\` when named), of its text as it is now, ranked — the most urgent first, a failed step last, the newest first within a rank. A card approved, declined or edited since its triage is left out. \`queued\`: how many cards wait for the step. ${ENTRY}`, query: viewQuery, returns: '`{ entries, queued }`' },
  { method: 'post', path: '/ui/api/triage', tag: 'Jobs', summary: 'Triage request cards', description: `Issue #3176 part 3: queue the request cards of \`source\` that \`keys\` names (at most ${TRIAGE_ASK_MAX}; all of the source's request cards when absent) for the tool-less step — no tools, no MCP, no shell, no memory write —, which summarizes and ranks each one in the background. It starts no job, approves nothing and writes nothing to GitHub. A key that is no request card of the source now, a card triaged already for its text as it is now, or one that waits already, is skipped with why. Each answer is recorded as \`source.request_triaged\`; GET /api/triage reads them. 404 for a source the hopper does not have.`, role: 'operator', body: triageBody, returns: '202 `{ queued, skipped }`: the keys queued, and each key skipped → why', errors: [404] },
];

export function registerTriageRoutes(app: FastifyInstance, o: { operator: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
  app.get('/api/triage', async (req) => {
    const { source } = parseWith(viewQuery, req.query ?? {});
    return o.tenant(req).triage.view(source);
  });
  app.post('/ui/api/triage', o.operator, async (req, reply) => {
    const { source, keys } = parseWith(triageBody, req.body);
    const asked = o.tenant(req).triage.ask(source, keys);
    if (!asked) throw new HttpError(404, `no job source named ${source}`);
    return reply.code(202).send(asked);
  });
}
