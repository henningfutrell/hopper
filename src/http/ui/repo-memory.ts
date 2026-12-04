// Repository memory (issue #2847, design.md "Repository memory"): the memory entries jobs learned of each repository, and a
// person's acts on them — add, edit, approve, disable, enable, remove, and retract every entry one job learned (issue
// #3174), each with the sign-in identity of the person —; and the settings record `repo-memory`, replaced
// whole against the version read. An entry is text every job of its repository is told, as the repository job rules are:
// least role to change, admin. `hopper memory` posts here.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MEMORY_KINDS, type RepoMemoryView } from '../../domain/repo-memory.ts';
import { actOnMemory, memoryView, writeMemorySettings } from '../../repo-memory/index.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

const kind = z.enum(MEMORY_KINDS);
const id = { id: z.string().min(1) };
export const repoMemoryQuery = z.object({ repo: z.string().optional(), store: z.string().optional(), job: z.string().min(1).optional() });
// The fields are checked by memoryEntryProblem when they are kept.
export const repoMemoryBody = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), repo: z.string().optional(), store: z.string().optional(), kind, area: z.string().optional(), text: z.string() }),
  z.strictObject({ action: z.literal('edit'), ...id, kind: kind.optional(), area: z.string().nullable().optional(), text: z.string().optional(), store: z.string().optional() }),
  z.strictObject({ action: z.literal('approve'), ...id }),
  z.strictObject({ action: z.literal('disable'), ...id }),
  z.strictObject({ action: z.literal('enable'), ...id }),
  z.strictObject({ action: z.literal('remove'), ...id }),
  z.strictObject({ action: z.literal('retract'), jobId: z.string().min(1), reason: z.string().max(1000).optional() }),
]);
// The settings are checked by memorySettingsProblem when they are written.
export const repoMemorySettingsBody = z.strictObject({ settings: z.unknown(), version: z.string().min(1) });

export const REPO_MEMORY_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/repo-memory', tag: 'Jobs', summary: 'The repository memory', description: 'Issue #2847: the memory entries of `repo` (`owner/name`), or of memory store `store` (issue #3174 part 6: `org:<owner>`, `global`, `conductor:<id>`, `private:<name>`; absent both: of every store), newest change first, only those job `job` learned when it is named (issue #3174) — each its kind, its `store` when it is in no repository\'s store (`convention`, `fix`, and with their layers on, issue #3174 part 4, `preference`, `daily`, `fact`, `episode`), area, text, state (`proposed`, `approved`, `disabled`, `flagged`, `retracted`), confidence, trust tier (`person`, `reviewed`, `job`), source job, `untrustedInput` and `promotion` (issue #3174 part 2: a `proposed` entry is staged, offered to no job, until it is promoted), the sign-in identity of the person who acted on it last, `jobIdentity` (issue #3174 part 8: the identity of the person who approved the request card of its job), a retraction, and times, and `expired` when it is too old to be offered —; the settings with their defaults, `layers` — each memory layer as it applies with no repository setting (`on`, `expireDays`, `minConfidence`) —, and the settings record\'s `version`. `hopper memory list` reads it.', query: repoMemoryQuery, returns: '`RepoMemoryView`' },
  { method: 'post', path: '/ui/api/repo-memory', tag: 'Jobs', summary: 'Add, edit, approve, disable, enable, remove or retract memory entries', description: 'Issue #2847. `add` (`repo` `owner/name`, or `store` — issue #3174 part 6: `org:<owner>`, `global`, `conductor:<id>`, `private:<name>`; only a person places an entry in a store that is no repository\'s —, `kind`, `area` a path, `text` one line of at most 1000 characters): approved at once, confidence 1 (409: the repository has it, or has 200). `edit` (`id` or its short id, and `kind`, `area` — null takes it away —, `text`, `store` — moves it to that memory store, issue #3174 part 6 —): renews its age and clears a flag. `approve`: a proposed, flagged or expired entry is offered again. `disable`, `enable`: out of use, and back. `remove`. Each is `repo_memory.changed`; an approval or an edit makes a job\'s entry `reviewed`. `retract` (issue #3174, `jobId`, `reason`): every entry that job learned, approved or not, is `retracted` — no job is offered it, a job learning it again does not bring it back, and it is not approved or enabled again (409) —, recorded as one `repo_memory.retracted`. The next job of the repository gets it. 404: no such entry. `hopper memory` posts here.', role: 'admin', body: repoMemoryBody, returns: '`{ entry: MemoryEntry }`, `{ removed: true }` for `remove`, `{ retracted: MemoryEntry[] }` for `retract`', errors: [400, 404, 409] },
  { method: 'post', path: '/ui/api/repo-memory/settings', tag: 'Jobs', summary: 'Replace the repository memory settings', description: 'Issue #2847. `settings`: `on` and `approval` (defaults true, true), `maxBytes` (256 to 16384, default 4096: what one job is told), `expireDays` (1 to 3650, default 180), `promoteGrade` (0 to 100, default 80) and `promoteReview` (default true) — issue #3174 part 2: with `approval` off, a job\'s staged entry is promoted when its job\'s automatic grade reaches `promoteGrade` or its completion review passes; never one of a job that handled untrusted input —, `retractOnQuarantine` (default true; issue #3174 part 5: a quarantine of a job retracts every entry it learned, and a job that ends quarantined keeps no memory line), `promoteCorroborations` (0 to 10, default 0; issue #3174 part 8: with approval off, this many later jobs that learned a staged entry again promote it), `retractOnCulprit` (default true; part 8: a landing batch\'s culprit retracts every entry its job learned), `layers` (issue #3174 part 4: `preferences`, `projects`, `daily`, `facts`, `episodes`, `lessons`, each `on`, `expireDays` 1 to 3650 and `minConfidence` 0 to 1; by default only `projects` and `lessons` are on, `daily` expires after 7 days and `facts` needs confidence 0.7), `repos` — `owner/name` or `owner/*` to its own `on`, `approval` and `layers` (layer to true or false) —, and `stores` (issue #3174 part 6: each private store, `private:<name>`, to its `readers` — `owner/name`, `owner/*` or `conductor:<id>`; a private store no reader names is offered to no job), against the `version` read from GET /api/repo-memory.', role: 'admin', body: repoMemorySettingsBody, returns: '`{ settings: MemorySettings, version }`', errors: [400, 409] },
];

const SETTINGS_STATUS = { invalid: 400, conflict: 409 } as const;

export function registerRepoMemoryRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts; clock: { now(): Date } }): void {
  app.get('/api/repo-memory', async (req): Promise<RepoMemoryView> => {
    const { repo, store, job } = parseWith(repoMemoryQuery, req.query);
    return memoryView(o.tenant(req).store, store ?? repo, o.clock.now(), job);
  });
  app.post('/ui/api/repo-memory', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the repository memory');
    const b = parseWith(repoMemoryBody, req.body);
    const act = b;
    const identity = s.identity.realm === 'none' ? undefined : { realm: s.identity.realm, subject: s.identity.subject };
    const r = actOnMemory(o.tenant(req).store, act as Parameters<typeof actOnMemory>[1], personOf(s), o.clock.now().toISOString(), randomUUID, identity);
    if ('no' in r) throw new HttpError(r.status, r.no);
    return r;
  });
  app.post('/ui/api/repo-memory/settings', o.admin, async (req) => {
    const { settings, version } = parseWith(repoMemorySettingsBody, req.body);
    const r = writeMemorySettings(o.tenant(req).store, settings, version);
    if (!r.ok) throw new HttpError(SETTINGS_STATUS[r.code], r.error);
    return { settings: r.settings, version: r.version };
  });
}
