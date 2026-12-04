// Repository memory's events (issue #2847, design.md "Repository memory"): an entry a job learned or found wrong, a
// person's act on one, a person's retraction of every entry of one job (issue #3174), the promotion of a vetted job's staged
// entries (issue #3174 part 2), and the entries a job was offered as it started. Part of EVENT_SCHEMAS (schemas.ts), with their
// docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { MEMORY_KINDS } from '../domain/memory-layers.ts';
import { PROMPT_FILTERS } from '../domain/prompt-filters.ts';

const strict = z.strictObject;
const kind = z.enum(MEMORY_KINDS);
/** Where an entry is (issue #3174 part 6): its repository's store (`repo`), or another memory store (`store`). */
const where = { repo: z.string().optional(), store: z.string().optional() };
/** The stores of the entries of one act: `repos` the repositories', `stores` the others' (issue #3174 part 6). */
const wheres = { repos: z.array(z.string()), stores: z.array(z.string()).optional() };

export const REPO_MEMORY_EVENT_SCHEMAS = {
  'repo_memory.learned': strict({
    entry: z.string(), ...where, kind, area: z.string().optional(), text: z.string(),
    state: z.enum(['proposed', 'approved']), confidence: z.number().min(0).max(1), again: z.boolean(),
  }),
  'repo_memory.flagged': strict({ entry: z.string(), ...where, reason: z.string() }),
  'repo_memory.filtered': strict({ ...where, kind, area: z.string().optional(), filters: z.array(z.enum(PROMPT_FILTERS)).min(1) }),
  'repo_memory.changed': strict({
    entry: z.string(), ...where, change: z.enum(['added', 'edited', 'approved', 'disabled', 'enabled', 'removed']), by: z.string(),
  }),
  'repo_memory.retracted': strict({ job: z.string(), entries: z.array(z.string()), ...wheres, by: z.string(), reason: z.string().optional() }),
  'repo_memory.promoted': strict({
    job: z.string(), entries: z.array(z.string()), ...wheres, by: z.enum(['grade', 'completion review', 'introspection']), score: z.number().min(0).max(100).optional(),
    jobs: z.number().int().min(1).optional(),
  }),
  'job.memory_offered': strict({ repo: z.string().optional(), conductor: z.string().optional(), stores: z.array(z.string()).optional(), entries: z.array(z.string()), left: z.number().int().min(0) }),
} as const;

/** Their part of the event reference (docs.ts). */
export const REPO_MEMORY_EVENT_DOCS = {
  'repo_memory.learned': 'A finished job wrote a memory line (issue #2847): `HOPPER_MEMORY <kind>[ <area>]: <text>` in its final message. A new entry is `proposed`: staged, offered to no job, until a person or a vetting of its job promotes it (issue #3174 part 2); `approved` only for an entry learned again; `again`: the repository had the same entry, and it is now more `confident` and its age renewed.',
  'repo_memory.flagged': 'A finished job wrote `HOPPER_MEMORY_WRONG <id>: <reason>` (issue #2847): the entry is `flagged`, and no job is offered it until a person approves or edits it.',
  'repo_memory.filtered': 'A finished job wrote a memory line that the prompt filters hit (issue #3176 part 11, the `promptFilters` security control on for its repository, its org, all the user\'s work or any machine): the line is not kept, and no entry is added or learned again. `filters`: the filters that hit it — `hidden-characters`, `hidden-comment`, `instruction-override`, `role-marker`, `secret-request`, `encoded-payload`; `kind` and `area` are the line\'s. Never the text.',
  'repo_memory.changed': 'A person added, edited, approved, disabled, enabled or removed a memory entry (issue #2847), from the UI, the API or `hopper memory`. The next job of the repository gets the change.',
  'repo_memory.retracted': 'A person retracted every memory entry job `job` learned (issue #3174), from the UI, the API or `hopper memory retract`, or its quarantine did (part 5, while the settings\' `retractOnQuarantine` is on: `by` `quarantine by <person>`, or `quarantine`, recorded only when it had an entry left), or a landing batch found its merged pull request the culprit (part 8, while `retractOnCulprit` is on: `by` `landing batch culprit`, recorded only when it had an entry left): each of `entries`, of `repos`, approved or not, is `retracted` — no job is offered it, and a job learning it again does not bring it back. `entries` is empty when the job had none left.',
  'repo_memory.promoted': 'A vetting of job `job` promoted its staged memory entries (issue #3174 part 2): with the repository\'s approval step off, its automatic grade (`by: grade`, `score` at the settings\' `promoteGrade` or above) its passed completion review (`by: completion review`: it finished, and names no defect), or the introspection (part 8, `by: introspection`: `jobs` later jobs of the same store learned the entry again, at the settings\' `promoteCorroborations` or more; `job` is the job that learned it first). Each of `entries`, of `repos`, is now `approved` and `reviewed`, and offered to the next job of its repository. An entry of a job that handled untrusted input is never promoted so: a person approves it.',
  'job.memory_offered': 'The memory entries of its repository this job was told as it started (issue #2847), by id, the most confident first; `left`: the approved ones that did not fit in the settings\' `maxBytes`. Recorded again at a later start only when they changed. Issue #3174 part 6: `stores`, the memory stores it read (its repository\'s, its org\'s, the global store and each private store whose readers name it); a conductor\'s turn names `conductor` (its id) in place of `repo`.',
} as const;

const ENTRY = '5b0e2c7a-0000-4000-8000-000000002847';

/** Their examples (examples.ts). */
export const REPO_MEMORY_EVENT_EXAMPLES = {
  'repo_memory.learned': { entry: ENTRY, repo: 'acme/app', kind: 'convention', text: 'Run `npm run check` before a push: it runs the type check, the lint and the tests.', state: 'proposed', confidence: 0.5, again: false },
  'repo_memory.flagged': { entry: ENTRY, repo: 'acme/app', reason: 'npm run check no longer runs the tests; npm test does.' },
  'repo_memory.filtered': { repo: 'acme/app', kind: 'convention', filters: ['instruction-override'] },
  'repo_memory.changed': { entry: ENTRY, repo: 'acme/app', change: 'approved', by: 'Pat' },
  'repo_memory.retracted': { job: 'job-1', entries: [ENTRY], repos: ['acme/app'], by: 'Pat', reason: 'It read an untrusted issue.' },
  'repo_memory.promoted': { job: 'job-1', entries: [ENTRY], repos: ['acme/app'], by: 'grade', score: 86 },
  'job.memory_offered': { repo: 'acme/app', stores: ['acme/app', 'org:acme', 'global'], entries: [ENTRY], left: 0 },
} as const;
