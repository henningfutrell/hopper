// The workflow events (issue #3178 part 3, design.md "Workflows: pipeline and judge-and-verify"): a person's begin and
// abort of a workflow instance, and an admin's change of the workflow setting. Part of EVENT_SCHEMAS (schemas.ts), with
// its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';

const instance = { by: z.string(), id: z.string(), key: z.string(), name: z.string(), version: z.string() };

export const WORKFLOW_EVENT_SCHEMAS = {
  'workflow.begun': z.strictObject({ ...instance, kind: z.enum(['pipeline', 'judge-verify']) }),
  'workflow.aborted': z.strictObject(instance),
  'workflows.changed': z.strictObject({ by: z.string(), enabled: z.boolean(), sessionSend: z.boolean(), sessionWake: z.boolean() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const WORKFLOW_EVENT_DOCS = {
  'workflow.begun': 'A person began a workflow instance (issue #3178, `POST /ui/api/workflows`): `id`, its saga; `key`, the user\'s id, `/`, the begin\'s key; `name`, `kind` (`pipeline` or `judge-verify`) and `version`, the workflow version it pinned. `by` is who. A second begin with the same key answers the first instance and records this again, with the version that instance pinned. Never the definition or the input: GET /api/workflows/:id reads the instance.',
  'workflow.aborted': 'A person aborted a workflow instance (issue #3178, `POST /ui/api/workflows/:id/abort`): its saga compensates, and cancels each stage that started, newest first. `id`, `key`, `name` and `version` as `workflow.begun`. `by` is who.',
  'workflows.changed': 'An admin changed the workflow setting (issue #3178, `POST /ui/api/workflows/settings`): `enabled`, whether a person may begin a workflow instance (off ends no instance that runs); `sessionSend`, whether a job or a person may send a session message (part 4); `sessionWake`, whether a send may wake a parked job or one on its own wait. `by` is who. It applies at the next begin or send, with no restart.',
} as const;

/** Its examples (examples.ts). */
export const WORKFLOW_EVENT_EXAMPLES = {
  'workflow.begun': { by: 'Pat', id: '5d0c1a7e-0000-4000-8000-000000000001', key: 'admin/release-42', name: 'release', kind: 'pipeline', version: '3f2a9c0d1e4b5a67' },
  'workflow.aborted': { by: 'Pat', id: '5d0c1a7e-0000-4000-8000-000000000001', key: 'admin/release-42', name: 'release', version: '3f2a9c0d1e4b5a67' },
  'workflows.changed': { by: 'Pat', enabled: true, sessionSend: true, sessionWake: false },
} as const;
