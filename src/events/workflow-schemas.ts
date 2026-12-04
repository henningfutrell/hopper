// The workflow events (issue #3178 part 3, design.md "Workflows: pipeline and judge-and-verify"): a person's begin and
// abort of a workflow instance, the save and removal of a named definition (part 6), and an admin's change of the workflow setting. Part of EVENT_SCHEMAS (schemas.ts), with
// its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';

const instance = { by: z.string(), id: z.string(), key: z.string(), name: z.string(), version: z.string() };

const child = { id: z.string(), key: z.string(), repo: z.string() };
const filed = { ...child, number: z.number().int(), url: z.string() };

export const WORKFLOW_EVENT_SCHEMAS = {
  'workflow.begun': z.strictObject({ ...instance, kind: z.enum(['pipeline', 'judge-verify']) }),
  'workflow.aborted': z.strictObject(instance),
  'workflow.definition_saved': z.strictObject({ by: z.string(), name: z.string(), kind: z.enum(['pipeline', 'judge-verify']), version: z.string(), replayed: z.boolean() }),
  'workflow.definition_removed': z.strictObject({ by: z.string(), name: z.string(), versions: z.number().int() }),
  'workflows.changed': z.strictObject({ by: z.string(), enabled: z.boolean(), sessionSend: z.boolean(), sessionWake: z.boolean() }),
  'workflow.child_sending': z.strictObject(child),
  'workflow.child_filed': z.strictObject({ ...filed, found: z.boolean().optional(), unassigned: z.array(z.string()).optional() }),
  'workflow.child_released': z.strictObject({ ...filed, jobId: z.string().optional() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const WORKFLOW_EVENT_DOCS = {
  'workflow.begun': 'A person began a workflow instance (issue #3178, `POST /ui/api/workflows`): `id`, its saga; `key`, the user\'s id, `/`, the begin\'s key; `name`, `kind` (`pipeline` or `judge-verify`) and `version`, the workflow version it pinned. `by` is who. A second begin with the same key answers the first instance and records this again, with the version that instance pinned. Never the definition or the input: GET /api/workflows/:id reads the instance.',
  'workflow.aborted': 'A person aborted a workflow instance (issue #3178, `POST /ui/api/workflows/:id/abort`): its saga compensates, and cancels each stage that started, newest first. `id`, `key`, `name` and `version` as `workflow.begun`. `by` is who.',
  'workflow.definition_saved': 'A person saved a workflow definition (issue #3178 part 6, `POST /ui/api/workflows/definitions`): `name`, `kind` and `version`, the workflow version it is kept as, now the newest of its name. `replayed`: that version was kept already, and only became the newest again. `by` is who. Never the definition: GET /api/workflows/definitions/:name reads it.',
  'workflow.definition_removed': 'A person removed a saved workflow definition (issue #3178 part 6, `POST /ui/api/workflows/definitions/:name/remove`): every version of `name`; `versions`, how many. An instance begun from it keeps the definition it pinned. `by` is who.',
  'workflows.changed': 'An admin changed the workflow setting (issue #3178, `POST /ui/api/workflows/settings`): `enabled`, whether a person may begin a workflow instance (off ends no instance that runs); `sessionSend`, whether a job or a person may send a session message (part 4); `sessionWake`, whether a send may wake a parked job or one on its own wait. `by` is who. It applies at the next begin or send, with no restart.',
  'workflow.child_sending': 'A workflow stage of the `child-issue` runner (issue #3217 part 2) is about to file its required child issue on `repo`, with the connection of the person who began the instance: `id`, the instance\'s saga; `key`, the stage key, the child\'s fan-out key and post key. Recorded once, before the call: a try again that finds this and no `workflow.child_filed` looks for the child on GitHub by its post key first, and files nothing twice.',
  'workflow.child_filed': 'The `child-issue` runner filed a stage\'s required child issue (issue #3217 part 2): `repo`, `number` and `url`, the child, with the job sources\' label and the account as assignee, so Intake lists it as a request card a person approves (a workflow filed it: never of a trusted origin). `id` and `key` as `workflow.child_sending`. `found`: a send that got no answer had filed it, found on GitHub by its post key. `unassigned`: the assignees GitHub did not set. The stage ends when the child\'s job ends.',
  'workflow.child_released': 'A workflow instance compensated, and the `child-issue` runner released a stage\'s child issue (issue #3217 part 2): it took the job sources\' label off it, so no job starts of it, after it cancelled its job that had not ended (`jobId`). A child whose job finished keeps its label and is not released. `id`, `key`, `repo`, `number` and `url` as `workflow.child_filed`.',
} as const;

/** Its examples (examples.ts). */
export const WORKFLOW_EVENT_EXAMPLES = {
  'workflow.begun': { by: 'Pat', id: '5d0c1a7e-0000-4000-8000-000000000001', key: 'admin/release-42', name: 'release', kind: 'pipeline', version: '3f2a9c0d1e4b5a67' },
  'workflow.aborted': { by: 'Pat', id: '5d0c1a7e-0000-4000-8000-000000000001', key: 'admin/release-42', name: 'release', version: '3f2a9c0d1e4b5a67' },
  'workflow.definition_saved': { by: 'Pat', name: 'release', kind: 'pipeline', version: '3f2a9c0d1e4b5a67', replayed: false },
  'workflow.definition_removed': { by: 'Pat', name: 'release', versions: 2 },
  'workflows.changed': { by: 'Pat', enabled: true, sessionSend: true, sessionWake: false },
  'workflow.child_sending': { id: '5d0c1a7e-0000-4000-8000-000000000001', key: 'wf-0a1b2c3d4e5f60718293a4b5c6d7e8f9', repo: 'owner/app' },
  'workflow.child_filed': { id: '5d0c1a7e-0000-4000-8000-000000000001', key: 'wf-0a1b2c3d4e5f60718293a4b5c6d7e8f9', repo: 'owner/app', number: 42, url: 'https://github.com/owner/app/issues/42' },
  'workflow.child_released': { id: '5d0c1a7e-0000-4000-8000-000000000001', key: 'wf-0a1b2c3d4e5f60718293a4b5c6d7e8f9', repo: 'owner/app', number: 42, url: 'https://github.com/owner/app/issues/42', jobId: '7f3e2d1c-0000-4000-8000-000000000002' },
} as const;
