// Workflows (issue #3178 part 3, design.md "Workflows: pipeline and judge-and-verify"): a person begins a versioned
// pipeline or judge-and-verify instance, reads it with the version it pinned, lists the ones that have not ended, and
// aborts one. The user's workflow setting turns the begin on; it is off when never set, and a change applies at the next
// begin, with no restart. Least role to begin or abort: operator; to change the setting: admin. Begin is a box action: its
// stages start jobs. The instance is a saga (src/workflows/): the routes add no queue of their own.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { checkWorkflowDefinition, type WorkflowInstanceView } from '../../domain/workflows.ts';
import { MAX_NOTE_CHARS, SESSION_KEY_RULE, sessionKeyOk } from '../../domain/types.ts';
import { ENDED_MOST, type Workflows } from '../../workflows/index.ts';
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
export const workflowSettingsBody = z.strictObject({ enabled: z.boolean().optional(), sessionSend: z.boolean().optional(), sessionWake: z.boolean().optional() })
  .refine((b) => Object.keys(b).length > 0, 'name at least one of enabled, sessionSend, sessionWake');
/** A session message (part 4, session_send): the target job, the idempotency key, the text, the generation seen, the wake. */
export const sessionSendBody = z.strictObject({
  to: z.string().min(1).max(200),
  key: z.string().refine(sessionKeyOk, SESSION_KEY_RULE),
  text: z.string().trim().min(1, 'the text is empty').max(MAX_NOTE_CHARS, `the text is at most ${MAX_NOTE_CHARS} characters`),
  generation: z.number().int().nonnegative().optional(),
  wake: z.boolean().optional(),
});
const abortBody = z.strictObject({ reason: z.string().trim().min(1).max(500).optional() });

const VIEW = '`WorkflowInstance`: `id` (the saga\'s), `key` (the user\'s id, `/`, the begin\'s key), `name`, `kind` (`pipeline` or `judge-verify`), `version` (the workflow version it pinned at its begin: the first 16 hex digits of the SHA-256 of its definition\'s canonical JSON), `state` (the saga\'s: `running`, `done`, `compensating`, `compensated`, `failed`), `outcome` (judge-and-verify: `accepted`, `rejected` or `rounds_exhausted`), `error`, `steps` (`name`, `state`), `verdicts` (`round`, `verdict`, `note`), `createdAt`, `endedAt`';
const DEFINITION = 'A `definition` is `{ kind: "pipeline", name, stages }` (1 to 20 stages, in order) or `{ kind: "judge-verify", name, workers, judge, maxRounds }` (1 to 10 workers, `maxRounds` 1 to 5, default 3); each stage `{ name, runner, input }`, names lower-case letters, digits and `-`. The runner `job` does a stage as a direct job of the person who began the instance: its `input` gives `brief` (needed), `title`, `labels`, `repo`, `executor`, `priority`.';

export const WORKFLOW_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/workflows', tag: 'Jobs', summary: 'Workflows', description: `Issue #3178: the workflow setting, the user's workflow instances that have not ended, oldest first, and (part 5) the ones that ended, newest first, at most ${ENDED_MOST}. Not cached. \`settings\`: \`enabled\`, whether a person may begin an instance (off when never set).`, returns: `\`{ settings, instances: WorkflowInstance[], ended: WorkflowInstance[] }\`; ${VIEW}` },
  { method: 'get', path: '/api/workflows/:id', tag: 'Jobs', summary: 'One workflow instance', description: 'Issue #3178: the instance, ended or not, with the version it pinned, its steps, its verdicts and its outcome. 404 for an instance of another user.', returns: VIEW, errors: [404] },
  { method: 'post', path: '/ui/api/workflows', tag: 'Jobs', summary: 'Begin a workflow instance', description: `Issue #3178: begins an instance of \`definition\` under \`key\`, with \`input\` (what its first stage gets, at most ${INPUT_MOST} characters as JSON). ${DEFINITION} The instance pins the definition and its version: a later change never moves it. One instance per key: a second begin with the same key answers the first, with the version it pinned then. 409 while the workflow setting is off. 400 for a definition that is not one. Recorded as \`workflow.begun\`. A box action: an API token needs to be a box token.`, role: 'operator', body: workflowBeginBody, returns: VIEW, errors: [400, 409, 503] },
  { method: 'post', path: '/ui/api/workflows/:id/abort', tag: 'Jobs', summary: 'Abort a workflow instance', description: 'Issue #3178: the saga compensates the instance: each stage that started is cancelled, newest first (the job of a stage that has not ended is cancelled). `reason` is optional. 404 for an instance of another user; 409 for one that ended. Recorded as `workflow.aborted`.', role: 'operator', body: abortBody, returns: VIEW, errors: [404, 409, 503] },
  { method: 'post', path: '/ui/api/workflows/settings', tag: 'Jobs', summary: 'Change the workflow setting', description: 'Issue #3178: `enabled`, whether a person may begin a workflow instance (off turns no instance that runs off: abort one to end it); `sessionSend` (part 4), whether a job or a person may send a session message; `sessionWake`, whether a send may wake a parked job or one on its own wait. Each off when never set; a field not named keeps its value. It applies at the next begin or send, with no restart. Recorded as `workflows.changed`.', role: 'admin', body: workflowSettingsBody, returns: '`{ enabled, sessionSend, sessionWake }`' },
  { method: 'post', path: '/ui/api/session-send', tag: 'Jobs', summary: 'Send a session message', description: `Issue #3178 part 4 (session_send): a message to the session of job \`to\`, queued on it as a note until its session gets it — at the next turn boundary while it runs, or as it starts or resumes, on any machine. \`key\` (${SESSION_KEY_RULE}) is its idempotency key: the same key from the same person again answers the first message (\`replayed: true\`) and appends nothing. \`generation\`, when given, is the job's \`attempts\` the sender saw: a send for an older generation is refused (409, superseded), and so is a send to a job a newer job of its item moved on from; a new job of its item never gets a message queued here. \`wake: true\` picks up a parked job or ends a job's own wait, only while \`sessionWake\` is on; else it waits for the job's next natural wake (\`notWoken\` says why). A running job sends one with \`POST /job/session-send\` and its proxy token. 409 while \`sessionSend\` is off, for an ended job, or a superseded send. Recorded as \`job.session_message_added\`. A box action.`, role: 'operator', body: sessionSendBody, returns: '`{ message: JobNote, replayed, generation, woken?, notWoken? }`', errors: [400, 404, 409] },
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
    const lists = o.workflows && userId !== undefined ? { instances: o.workflows.open(userId), ended: o.workflows.ended(userId) } : { instances: [], ended: [] };
    return { settings: o.tenant(req).store.settings.getWorkflows(), ...lists };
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
    const asked = parseWith(workflowSettingsBody, req.body), t = o.tenant(req);
    return t.store.tx(() => {
      const next = { ...t.store.settings.getWorkflows(), ...asked };
      t.store.settings.setWorkflows(next);
      t.store.events.append({ type: 'workflows.changed', data: { by: personOf(s), ...next } });
      return next;
    });
  });

  // session_send (part 4): a person's session message to a job, through the UI session or an API token.
  app.post('/ui/api/session-send', o.operator, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to send a session message');
    const b = parseWith(sessionSendBody, req.body);
    const acting = actingOf(s);
    return o.tenant(req).engine.sessionSend(b, { by: acting.person, via: acting.via });
  });
}
