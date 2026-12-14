// The transcript archives (issue #3320, design.md "Transcript archives"): a person downloads a job's archive as a zip, or
// reads it — its manifest, and one entry as turns, a page at a time —, through a UI session or an API token. Operator, as
// the job's transcript is: Access decides each read as for the job's terminal (`terminal#can_attach`). A daily archive, the
// supporting calls that named no job, is the admin's. Reads only: each is recorded in the audit read log (issue #3323,
// `audit.read`), and they change nothing else.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { readArchive } from '../../agent-calls/archives.ts';
import type { Access } from '../../authz/service.ts';
import type { Clock } from '../../domain/ports.ts';
import { roleAllows, type UiRole } from '../../domain/types.ts';
import { transcriptPage, TRANSCRIPT_PAGE } from '../../domain/transcript.ts';
import { DAY, dailyArchiveId, entryTurns, jobArchiveId, type TranscriptArchiveEntryPage, type TranscriptArchiveView } from '../../domain/transcript-archives.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { recordAuditRead } from './audit-reads.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

export const archiveReadBody = z.strictObject({
  path: z.string().min(1).max(300).optional().describe('the entry to read as turns, as the manifest names it; absent: the manifest'),
  before: z.number().int().min(0).optional().describe('the turns before this turn (its index); absent: the newest turns'),
  limit: z.number().int().min(1).max(100).optional().describe(`how many turns at most (default ${TRANSCRIPT_PAGE})`),
});
const idParams = z.object({ id: z.string() });
const dayParams = z.object({ day: z.string().regex(DAY) });

export const TRANSCRIPT_ARCHIVE_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/jobs/:id/transcript-archive', tag: 'Jobs', summary: 'Download a job\'s transcript archive', description: 'Issue #3320: the zip of the job\'s agent transcripts, kept apart from its checkpoint: `job/session.jsonl` (the job agent\'s own session), `job/subagents.jsonl` (its subagents\'), `calls/…json` (each supporting call made for the job, its dialogue as `{ turns }`) and `manifest.json` (each entry\'s caller, callee, class `job` or `supporting`, times, tokens and cost; a watcher run that acted on the job as a `run` row naming its own job). Secrets are scrubbed, as in checkpoints. Operator; Access decides as for the job\'s terminal (`terminal#can_attach`). 404: the job has no archive. Recorded in the audit read log (issue #3323, `audit.read`, kind `archive-download`); changes nothing else.', role: 'operator', returns: '`application/zip`', errors: [403, 404] },
  { method: 'post', path: '/ui/api/jobs/:id/transcript-archive', tag: 'Jobs', summary: 'Read a job\'s transcript archive', description: 'Issue #3320: with no `path`, the archive and its manifest\'s rows (`TranscriptArchiveView`); with a `path` the manifest names, that entry as turns, as the job\'s transcript reads them — the newest `limit` turns before turn `before` —, with its manifest row (`TranscriptArchiveEntryPage`). Access decides as for the job\'s terminal (`terminal#can_attach`). 404: no archive, or no such entry. Recorded in the audit read log (issue #3323, `audit.read`, kind `archive` or `archive-entry`); changes nothing else.', role: 'operator', body: archiveReadBody, returns: '`TranscriptArchiveView` or `TranscriptArchiveEntryPage`', errors: [400, 403, 404] },
  { method: 'get', path: '/api/transcript-archives/daily/:day', tag: 'Jobs', summary: 'Download a day\'s transcript archive', description: 'Issue #3320: the zip of the supporting calls of `day` (`YYYY-MM-DD`, UTC) that named no job (a lane-count pick, a draft), as a job\'s archive keeps its calls, with its manifest. Written once its day ended. Admin. 404: no archive of that day. Recorded in the audit read log (issue #3323, `audit.read`, kind `daily-archive-download`); changes nothing else.', role: 'admin', returns: '`application/zip`', errors: [403, 404] },
];

/** The signed-in person, who holds at least `role`. */
function personOf(req: FastifyRequest, role: UiRole, what: string): { userId: string } {
  const s = signedInOf(req);
  if (!s) throw new HttpError(401, `sign in to read ${what}`);
  if (!roleAllows(s.role, role)) throw new HttpError(403, `reading ${what} needs the ${role} role`);
  return s;
}

const zipReply = (reply: FastifyReply, zip: Buffer, name: string): FastifyReply =>
  reply.type('application/zip').header('content-disposition', `attachment; filename="${name}"`).header('x-content-type-options', 'nosniff').send(zip);

export function registerTranscriptArchiveRoutes(app: FastifyInstance, o: { operator: Guard; tenant: (req: FastifyRequest) => TenantParts; access: Pick<Access, 'decideTerminal'>; clock: Clock }): void {
  /** The job's archive id, once Access allows the person to read its transcripts. */
  async function allowed(req: FastifyRequest, id: string): Promise<string> {
    const s = personOf(req, 'operator', 'a job\'s transcript archive');
    if (!o.tenant(req).store.jobs.get(id)) throw new HttpError(404, `job ${id} not found`);
    const d = await o.access.decideTerminal(s.userId, { ownerId: s.userId, jobId: id });
    if (!d.allowed) throw new HttpError(403, `the job's transcript archive is refused: ${d.reason}`);
    return jobArchiveId(id);
  }

  app.get('/api/jobs/:id/transcript-archive', async (req, reply) => {
    const { id } = parseWith(idParams, req.params);
    const { store } = o.tenant(req);
    const zip = store.transcriptArchives.zip(await allowed(req, id));
    if (!zip) throw new HttpError(404, `job ${id} has no transcript archive`);
    recordAuditRead(req, store, o.clock, { kind: 'archive-download', record: id, jobId: id });
    return zipReply(reply, zip, `job-${id}-transcripts.zip`);
  });

  app.post('/ui/api/jobs/:id/transcript-archive', o.operator, async (req): Promise<TranscriptArchiveView | TranscriptArchiveEntryPage> => {
    const { id } = parseWith(idParams, req.params);
    const { path, ...page } = parseWith(archiveReadBody, req.body ?? {});
    const archiveId = await allowed(req, id), { store } = o.tenant(req);
    const archive = store.transcriptArchives.get(archiveId), zip = store.transcriptArchives.zip(archiveId);
    if (!archive || !zip) throw new HttpError(404, `job ${id} has no transcript archive`);
    const read = await readArchive(zip, path);
    if (path === undefined) {
      recordAuditRead(req, store, o.clock, { kind: 'archive', record: id, jobId: id });
      return { archive, entries: read.manifest.entries };
    }
    const entry = read.manifest.entries.find((e) => e.path === path);
    if (!entry || read.text === undefined) throw new HttpError(404, `job ${id}'s transcript archive holds no entry ${path}`);
    recordAuditRead(req, store, o.clock, { kind: 'archive-entry', record: id, jobId: id, path });
    return { entry, ...transcriptPage(entryTurns(entry, read.text), page) };
  });

  app.get('/api/transcript-archives/daily/:day', async (req, reply) => {
    personOf(req, 'admin', 'a daily transcript archive');
    const { day } = parseWith(dayParams, req.params);
    const { store } = o.tenant(req);
    const zip = store.transcriptArchives.zip(dailyArchiveId(day));
    if (!zip) throw new HttpError(404, `no transcript archive of ${day}`);
    recordAuditRead(req, store, o.clock, { kind: 'daily-archive-download', record: day });
    return zipReply(reply, zip, `supporting-calls-${day}.zip`);
  });
}
