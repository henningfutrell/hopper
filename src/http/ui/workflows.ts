// Workflows (issue #3178 part 3, design.md "Workflows: pipeline and judge-and-verify"): a person begins a versioned
// pipeline or judge-and-verify instance, reads it with the version it pinned, lists the ones that have not ended, and
// aborts one. The user's workflow setting turns the begin on; it is off when never set, and a change applies at the next
// begin, with no restart. Least role to begin or abort: operator; to change the setting: admin. Begin is a box action: its
// stages start jobs. The instance is a saga (src/workflows/): the routes add no queue of their own.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { checkWorkflowDefinition, type WorkflowInstanceView } from '../../domain/workflows.ts';
import type { Workflows } from '../../workflows/index.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import { signedInOf, userIdOf, type TenantParts } from '../tenants.ts';
import { actingOf, personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

/** The most characters of a begin's input, as JSON: it goes into each stage's job brief, cut there at 20,000. */
const INPUT_MOST = 64_000;
const idParams = z.object({ id: z.string().min(1).max(200) });
export const workflowBeginBody = z.strictObject({
  definition: z.unknown(),
  key: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/, 'a key is 1 to 100 letters, digits, `.`, `_` or `-`'),
  input: z.record(z.string(), z.unknown()).refine((v) => JSON.stringify(v).length <= INPUT_MOST, `the input is at most ${INPUT_MOST} characters as JSON`).default({}),
});
export const workflowSettingsBody = z.strictObject({ enabled: z.boolean() });
const abortBody = z.strictObject({ reason: z.string().trim().min(1).max(500).optional() });

const VIEW = '`WorkflowInstance`: `id` (the saga\'s), `key` (the user\'s id, `/`, the begin\'s key), `name`, `kind` (`pipeline` or `judge-verify`), `version` (the workflow version it pinned at its begin: the first 16 hex digits of the SHA-256 of its definition\'s canonical JSON), `state` (the saga\'s: `running`, `done`, `compensating`, `compensated`, `failed`), `outcome` (judge-and-verify: `accepted`, `rejected` or `rounds_exhausted`), `error`, `steps` (`name`, `state`), `verdicts` (`round`, `verdict`, `note`), `createdAt`, `endedAt`';
const DEFINITION = 'A `definition` is `{ kind: "pipeline", name, stages }` (1 to 20 stages, in order) or `{ kind: "judge-verify", name, workers, judge, maxRounds }` (1 to 10 workers, `maxRounds` 1 to 5, default 3); each stage `{ name, runner, input }`, names lower-case letters, digits and `-`. The runner `job` does a stage as a direct job of the person who began the instance: its `input` gives `brief` (needed), `title`, `labels`, `repo`, `executor`, `priority`.';

export const WORKFLOW_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/workflows', tag: 'Jobs', summary: 'Workflows', description: `Issue #3178: the workflow setting and the user's workflow instances that have not ended, oldest first. Not cached. \`settings\`: \`enabled\`, whether a person may begin an instance (off when never set).`, returns: `\`{ settings, instances: WorkflowInstance[] }\`; ${VIEW}` },
  { method: 'get', path: '/api/workflows/:id', tag: 'Jobs', summary: 'One workflow instance', description: 'Issue #3178: the instance, ended or not, with the version it pinned, its steps, its verdicts and its outcome. 404 for an instance of another user.', returns: VIEW, errors: [404] },
  { method: 'post', path: '/ui/api/workflows', tag: 'Jobs', summary: 'Begin a workflow instance', description: `Issue #3178: begins an instance of \`definition\` under \`key\`, with \`input\` (what its first stage gets, at most ${INPUT_MOST} characters as JSON). ${DEFINITION} The instance pins the definition and its version: a later change never moves it. One instance per key: a second begin with the same key answers the first, with the version it pinned then. 409 while the workflow setting is off. 400 for a definition that is not one. Recorded as \`workflow.begun\`. A box action: an API token needs to be a box token.`, role: 'operator', body: workflowBeginBody, returns: VIEW, errors: [400, 409, 503] },
  { method: 'post', path: '/ui/api/workflows/:id/abort', tag: 'Jobs', summary: 'Abort a workflow instance', description: 'Issue #3178: the saga compensates the instance: each stage that started is cancelled, newest first (the job of a stage that has not ended is cancelled). `reason` is optional. 404 for an instance of another user; 409 for one that ended. Recorded as `workflow.aborted`.', role: 'operator', body: abortBody, returns: VIEW, errors: [404, 409, 503] },
  { method: 'post', path: '/ui/api/workflows/settings', tag: 'Jobs', summary: 'Turn workflows on or off', description: 'Issue #3178: `enabled`, whether a person may begin a workflow instance. Off turns no instance that runs off: abort one to end it. It applies at the next begin, with no restart. Recorded as `workflows.changed`.', role: 'admin', body: workflowSettingsBody, returns: '`{ enabled }`' },
];

const ABSENT = 'workflows are not part of this hopper';

export function registerWorkflowRoutes(app: FastifyInstance, o: { operator: Guard; admin: Guard; tenant: (req: FastifyRequest) => TenantParts; workflows?: Workflows }): void {
  const service = (): Workflows => {
    if (!o.workflows) throw new HttpError(503, ABSENT);
    return o.workflows;
  };
  /** The request's user's instance `id`, else 404. */
  const own = (req: FastifyRequest, id: string): WorkflowInstanceView => {
    const v = service().instance(id);
    if (!v || v.userId === undefined || v.userId !== userIdOf(req)) throw new HttpError(404, `workflow instance ${id} not found`);
    return v;
  };

  app.get('/api/workflows', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const userId = userIdOf(req);
    return { settings: o.tenant(req).store.settings.getWorkflows(), instances: o.workflows && userId !== undefined ? o.workflows.open(userId) : [] };
  });
  app.get('/api/workflows/:id', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return own(req, parseWith(idParams, req.params).id);
  });

  app.post('/ui/api/workflows', o.operator, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to begin a workflow');
    const b = parseWith(workflowBeginBody, req.body), t = o.tenant(req), workflows = service();
    if (!t.store.settings.getWorkflows().enabled) throw new HttpError(409, 'workflows are off: an admin turns them on (POST /ui/api/workflows/settings)');
    try {
      checkWorkflowDefinition(b.definition);
    } catch (e) {
      throw new HttpError(400, `definition: ${(e as Error).message}`);
    }
    const saga = workflows.begin({ definition: b.definition, key: `${s.userId}/${b.key}`, input: b.input, userId: s.userId, by: actingOf(s) });
    const v = workflows.instance(saga.id)!;
    t.store.events.append({ type: 'workflow.begun', data: { by: personOf(s), id: v.id, key: v.key, name: v.name, kind: v.kind, version: v.version } });
    return v;
  });

  app.post('/ui/api/workflows/:id/abort', o.operator, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to abort a workflow');
    const { id } = parseWith(idParams, req.params), { reason } = parseWith(abortBody, req.body ?? {});
    const v = own(req, id);
    if (!service().abort(id, reason ?? `aborted by ${personOf(s)}`)) throw new HttpError(409, `workflow instance ${id} has ended`);
    o.tenant(req).store.events.append({ type: 'workflow.aborted', data: { by: personOf(s), id: v.id, key: v.key, name: v.name, version: v.version } });
    return service().instance(id)!;
  });

  app.post('/ui/api/workflows/settings', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the workflow setting');
    const { enabled } = parseWith(workflowSettingsBody, req.body), t = o.tenant(req);
    t.store.tx(() => {
      t.store.settings.setWorkflows({ enabled });
      t.store.events.append({ type: 'workflows.changed', data: { by: personOf(s), enabled } });
    });
    return { enabled };
  });
}
