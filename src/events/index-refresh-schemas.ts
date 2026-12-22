// The index refreshes' events (issue #3456 part 4, design.md "Shared tools attached to jobs"): a refresh saved, removed,
// granted the vault or its grant taken back, and each run's start and end. No job: a run has none. Never a run's output, a
// variable or a secret's value. Part of EVENT_SCHEMAS (schemas.ts), with their docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';

const strict = z.strictObject;
const where = { server: z.string(), repo: z.string() };
const ended = { ...where, run: z.string(), commit: z.string(), exit: z.number().int(), seconds: z.number().int().min(0), problem: z.string().optional() };

export const INDEX_REFRESH_EVENT_SCHEMAS = {
  'index_refresh.saved': strict({ ...where, on: z.boolean(), template: z.string(), by: z.string(), granted: z.boolean() }),
  'index_refresh.removed': strict({ ...where, by: z.string() }),
  'index_refresh.granted': strict({ ...where, template: z.string(), secrets: z.array(z.string()), by: z.string() }),
  'index_refresh.revoked': strict({ ...where, by: z.string() }),
  'index_refresh.run_started': strict({ ...where, run: z.string(), commit: z.string(), trigger: z.enum(['due', 'now']), box: z.string(), template: z.string(), secrets: z.array(z.string()).optional() }),
  'index_refresh.run_finished': strict(ended),
  'index_refresh.run_failed': strict({ ...ended, outcome: z.enum(['failed', 'interrupted']) }),
} as const;

/** Their part of the event reference (docs.ts). */
export const INDEX_REFRESH_EVENT_DOCS = {
  'index_refresh.saved': 'An admin saved an index refresh (issue #3456): while it is `on`, the hopper refreshes the shared index that the MCP server `server` answers from after each new commit on the landing branch of `repo`, in a new sandbox of `template`. `granted`: it keeps its vault grant; a save that changes the template, the command, the SCIP paths or the variables takes the grant back. `by` who saved it.',
  'index_refresh.removed': 'An admin removed an index refresh and its runs (issue #3456). The index itself stays as it is.',
  'index_refresh.granted': 'A person granted an index refresh the vault (issue #3456), after Access allowed it (OpenFGA `vault_grant#can_grant`, the key `refresh:<server>:<owner/name>`): its runs get the vault `secrets` its variables name, copied into their sandbox. No job gets them by it.',
  'index_refresh.revoked': 'A person took an index refresh\'s vault grant back (issue #3456): it starts no run that needs a vault secret until a person grants it again.',
  'index_refresh.run_started': 'A run of an index refresh started (issue #3456): the landing branch of `repo` has the new commit `commit` (`trigger` `due`), or a person ran it now (`now`). Its sandbox `box` of `template` runs the refresh command on a fresh checkout of `commit`; `secrets` the names of the vault secrets copied in, never a value.',
  'index_refresh.run_finished': 'A run of an index refresh ended with exit code 0 (issue #3456): the shared index of `repo` is at `commit`. `seconds` how long it took.',
  'index_refresh.run_failed': 'A run of an index refresh failed (issue #3456): the command exited non-zero, it timed out, or the hopper could not start it (`exit` 125 and `problem`). `outcome` `interrupted`: a hopper stopped while it ran; the same commit is tried again, 3 runs at most. The health list shows the refresh until a run of it succeeds. No job fails by it.',
} as const;

const RUN = '7d3c1e2a-0000-4000-8000-000000003456', COMMIT = '3f2a9c0d1e4b5a6c7d8e9f001122334455667788';
const AT = { server: 'spannercg', repo: 'acme/app' };

/** Their examples (examples.ts). */
export const INDEX_REFRESH_EVENT_EXAMPLES = {
  'index_refresh.saved': { ...AT, on: true, template: 'spannercg-writer', by: 'Pat', granted: false },
  'index_refresh.removed': { ...AT, by: 'Pat' },
  'index_refresh.granted': { ...AT, template: 'spannercg-writer', secrets: ['SPANNERCG_WRITER'], by: 'Pat' },
  'index_refresh.revoked': { ...AT, by: 'Pat' },
  'index_refresh.run_started': { ...AT, run: RUN, commit: COMMIT, trigger: 'due', box: 'hopper-need-spannercg-writer-7d3c1e2a', template: 'spannercg-writer', secrets: ['SPANNERCG_WRITER'] },
  'index_refresh.run_finished': { ...AT, run: RUN, commit: COMMIT, exit: 0, seconds: 95 },
  'index_refresh.run_failed': { ...AT, run: RUN, commit: COMMIT, exit: 1, seconds: 12, outcome: 'failed' },
} as const;
