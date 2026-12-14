// The transcript archives (issue #3320, design.md "Transcript archives"): each job's agent transcripts kept as one zip, apart
// from its checkpoint. An archive holds the job agent's own session (the latest of the one read as a run ended and its
// checkpoint's, both scrubbed) and its subagents' logs, every supporting call made for the job (each agent-call record's
// dialogue, scrubbed when it was kept, issue #3317), and a manifest: each entry's caller, callee, class, times, tokens and
// cost. A watcher run that acted on the job is listed there too; its own transcript is in its own job's archive. It is
// written as a run ends, once more when its job ends, and again when a call made for it ends after that (a completion model
// review, for example): each write adds to what the archive held, so a record its retention removed stays in it. The
// supporting calls that name no job go into a daily archive of the user, once their day ended. The pass removes the archives
// past their retention (`archiveRetentionDays`), counted from their job's end or their day's; and the entries of the audit
// read log past theirs (`readLogRetentionDays`, issue #3323).
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { strFromU8, strToU8, unzip, zip, type AsyncUnzipOptions, type Unzipped } from 'fflate';
import { agentCallSettingsOf, type AgentCallRecord } from '../domain/agent-calls.ts';
import { readLogRetentionCut } from '../domain/audit-reads.ts';
import { JOB_CALL_SUBSYSTEM } from '../domain/job-calls.ts';
import type { Clock } from '../domain/ports.ts';
import type { UserStore } from '../domain/store.ts';
import {
  archiveRetentionCut, callPath, dailyArchiveId, dayEnd, dayOf, jobArchiveId, mergedEntries, MANIFEST_PATH, SESSION_PATH, SUBAGENTS_PATH,
  type TranscriptArchive, type TranscriptArchiveEntry, type TranscriptArchiveManifest,
} from '../domain/transcript-archives.ts';
import { TERMINAL_STATUSES, type Job } from '../domain/types.ts';
import { requestedModelOf } from '../domain/usage-events.ts';

const unpackGz = promisify(gunzip);
const zipAsync = promisify(zip) as (files: Record<string, Uint8Array>, o: { level: 6 }) => Promise<Uint8Array>;
const unzipAsync = promisify(unzip) as (data: Uint8Array, o?: AsyncUnzipOptions) => Promise<Unzipped>;

/** How often the archive pass runs. */
export const ARCHIVE_PASS_MS = 5 * 60_000;
/** How far back the pass looks for ended jobs whose archive was not written after their end. */
export const ARCHIVE_WINDOW_MS = 2 * 86_400_000;
/** The events of a job's end. */
export const JOB_ENDS = ['job.finished', 'job.failed', 'job.cancelled', 'job.rejected'] as const;
/** The records read at once. */
const PAGE = 500;

/** The job agent's session as a run ended: its log and its subagents' logs, each gzip and scrubbed, and when they were read. */
export interface ArchiveSession { session?: Buffer; subagents?: Buffer; readAt: string }

export interface TranscriptArchives {
  /** Writes the job's archive now, or adds to it; with the session read as a run ended. Answers the archive, or undefined: nothing to keep. */
  write(jobId: string, fresh?: ArchiveSession): Promise<TranscriptArchive | undefined>;
  /** Writes the daily archive of `day` (`YYYY-MM-DD`), or adds to it. */
  day(day: string): Promise<TranscriptArchive | undefined>;
  /** One pass: the ended jobs, the calls that ended since the last pass, the last two days, and the retention. Never throws. */
  pass(): Promise<{ written: number; pruned: number }>;
}

type Store = Pick<UserStore, 'jobs' | 'checkpoints' | 'agentCalls' | 'transcriptArchives' | 'auditReads' | 'watcherActs' | 'tokenLedger' | 'settings' | 'events'>;
type Files = Record<string, Uint8Array>;

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Every complete record the query keeps but a job's run record, oldest first, a page at a time. */
function recordsOf(store: Store, q: { jobId?: string; noJob?: boolean; since?: string; before?: string }): AgentCallRecord[] {
  const out: AgentCallRecord[] = [];
  for (let before = q.before; ;) {
    const page = store.agentCalls.list({ ...q, ...(before ? { before } : {}), limit: PAGE });
    out.push(...page);
    if (page.length < PAGE) break;
    before = page.at(-1)!.startedAt;
  }
  // A job's run record (issue #3319 part 3) is left out: its dialogue is the job's session, which the archive holds whole.
  return out.filter((r) => r.outcome !== 'started' && r.caller.subsystem !== JOB_CALL_SUBSYSTEM).reverse();
}

/** The archive's files and manifest as kept, or none. */
async function keptOf(store: Store, id: string): Promise<{ files: Files; manifest?: TranscriptArchiveManifest }> {
  const zipped = store.transcriptArchives.zip(id);
  if (!zipped) return { files: {} };
  const files = await unzipAsync(zipped);
  const m = files[MANIFEST_PATH];
  return { files, ...(m ? { manifest: JSON.parse(strFromU8(m)) as TranscriptArchiveManifest } : {}) };
}

/** Each record's dialogue as a file, and its manifest row. */
async function callEntries(store: Store, records: readonly AgentCallRecord[], files: Files): Promise<TranscriptArchiveEntry[]> {
  const rows: TranscriptArchiveEntry[] = [];
  for (const r of records) {
    const dialogue = store.agentCalls.dialogue(r.id);
    const path = dialogue ? callPath(r) : undefined;
    if (dialogue && path) files[path] = await unpackGz(dialogue);
    rows.push({
      ...(path ? { path } : {}), kind: 'call', class: r.class, caller: r.caller, callee: r.callee, startedAt: r.startedAt, ...(r.endedAt ? { endedAt: r.endedAt } : {}),
      outcome: r.outcome, callId: r.id, ...(r.scope.jobId ? { jobId: r.scope.jobId } : {}), ...(r.use ? { use: r.use } : {}), ...(r.truncated ? { truncated: true as const } : {}),
    });
  }
  return rows;
}

/** The job session's manifest row: its tokens from the token ledger, its model where the ledger names one. */
function sessionEntry(store: Store, job: Job, path: string, readAt: string, kind: 'session' | 'subagents'): TranscriptArchiveEntry {
  const rows = kind === 'session' ? store.tokenLedger.list({ jobId: job.id }) : [];
  const use = rows.reduce((u, e) => ({ input: u.input + e.input, output: u.output + e.output, cacheRead: u.cacheRead + e.cacheRead, cacheWrite: u.cacheWrite + e.cacheWrite }), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  const model = [...rows].sort((a, b) => b.output - a.output)[0]?.model, requested = requestedModelOf(job);
  return {
    path, kind, class: 'job', caller: { subsystem: 'job', actor: { kind: 'agent', id: job.id } },
    callee: { harness: 'claude-code', ...(requested ? { requestedModel: requested } : {}), ...(model ? { model } : {}) },
    ...(job.startedAt ? { startedAt: job.startedAt } : {}), ...(job.finishedAt ? { endedAt: job.finishedAt } : {}), readAt, ...(rows.length ? { use } : {}),
  };
}

/** The archive's manifest, and the text of the file `path` when it names one; undefined: no such file. */
export async function readArchive(zipped: Buffer, path?: string): Promise<{ manifest: TranscriptArchiveManifest; text?: string }> {
  const files = await unzipAsync(zipped, { filter: (f) => f.name === MANIFEST_PATH || f.name === path });
  const m = files[MANIFEST_PATH], f = path ? files[path] : undefined;
  if (!m) throw new Error('the archive holds no manifest');
  return { manifest: JSON.parse(strFromU8(m)) as TranscriptArchiveManifest, ...(f ? { text: strFromU8(f) } : {}) };
}

export function createTranscriptArchives(o: { store: Store; clock: Clock; warn?: (line: string) => void }): TranscriptArchives {
  const { store } = o, warn = o.warn ?? ((line: string) => { console.warn(line); });
  const now = (): string => o.clock.now().toISOString();
  /** One write of an archive at a time: each reads what the last kept. */
  const writing = new Map<string, Promise<unknown>>();
  /** The ended jobs that had nothing to keep: not looked at again by this host. */
  const empty = new Set<string>();
  let watermark = new Date(o.clock.now().getTime() - 86_400_000).toISOString();

  function serial<T>(id: string, run: () => Promise<T>): Promise<T> {
    const next = (writing.get(id) ?? Promise.resolve()).then(run, run);
    writing.set(id, next);
    void next.finally(() => { if (writing.get(id) === next) writing.delete(id); }).catch(() => undefined);
    return next;
  }

  async function keep(a: Omit<TranscriptArchive, 'bytes' | 'entries'>, files: Files, entries: TranscriptArchiveEntry[], manifest: Omit<TranscriptArchiveManifest, 'entries' | 'writtenAt'>): Promise<TranscriptArchive> {
    const m: TranscriptArchiveManifest = { ...manifest, writtenAt: a.writtenAt, entries };
    const zipped = Buffer.from(await zipAsync({ ...files, [MANIFEST_PATH]: strToU8(JSON.stringify(m, null, 2)) }, { level: 6 }));
    const kept: TranscriptArchive = { ...a, bytes: zipped.length, entries: entries.length };
    store.transcriptArchives.put(kept, zipped);
    return kept;
  }

  async function writeJob(jobId: string, fresh?: ArchiveSession): Promise<TranscriptArchive | undefined> {
    const id = jobArchiveId(jobId), job = store.jobs.get(jobId), before = store.transcriptArchives.get(id);
    if (!job) {
      // Its job is gone: the archive stays as it is, and the pass looks at it no more.
      if (before && !before.ended) store.transcriptArchives.put({ ...before, ended: true }, store.transcriptArchives.zip(id)!);
      return before;
    }
    const { files, manifest } = await keptOf(store, id);
    const fresh_: TranscriptArchiveEntry[] = [];
    // The newest session: the one read as a run ended, the checkpoint's, or the one kept.
    const keptAt = manifest?.entries.find((e) => e.kind === 'session')?.readAt ?? '';
    const checkpoint = store.checkpoints.get(jobId);
    const read = fresh?.session ? { session: fresh.session, at: fresh.readAt } : undefined;
    const newest = [read, checkpoint?.session ? { session: checkpoint.session, at: checkpoint.at } : undefined]
      .filter((x): x is { session: Buffer; at: string } => x !== undefined && x.at > keptAt).sort((a, b) => b.at.localeCompare(a.at))[0];
    if (newest) { files[SESSION_PATH] = await unpackGz(newest.session); fresh_.push(sessionEntry(store, job, SESSION_PATH, newest.at, 'session')); }
    if (fresh?.subagents) { files[SUBAGENTS_PATH] = await unpackGz(fresh.subagents); fresh_.push(sessionEntry(store, job, SUBAGENTS_PATH, fresh.readAt, 'subagents')); }
    const records = recordsOf(store, { jobId });
    fresh_.push(...await callEntries(store, records, files));
    // A watcher run that acted on the job: its transcript is its own job's archive.
    for (const act of store.watcherActs.list({ jobId, limit: 100 })) {
      if (act.runJobId && act.runJobId !== jobId) fresh_.push({ kind: 'run', class: 'supporting', caller: { subsystem: 'room-watcher', actor: { kind: 'agent', id: act.runJobId } }, callee: {}, startedAt: act.at, jobId: act.runJobId });
    }
    const entries = mergedEntries(manifest?.entries ?? [], fresh_);
    if (entries.length === 0) return undefined;
    const ended = TERMINAL_STATUSES.includes(job.status), at = now();
    const through = [before?.callsThrough, ...records.map((r) => r.endedAt)].filter((x): x is string => !!x).sort().at(-1);
    return keep({ id, kind: 'job', jobId, at: ended ? job.finishedAt ?? job.updatedAt : at, writtenAt: at, ended, ...(through ? { callsThrough: through } : {}) }, files, entries, { version: 1, kind: 'job', jobId });
  }

  async function writeDay(day: string): Promise<TranscriptArchive | undefined> {
    const id = dailyArchiveId(day), before = store.transcriptArchives.get(id);
    const records = recordsOf(store, { noJob: true, since: `${day}T00:00:00.000Z`, before: dayEnd(day) });
    const through = [before?.callsThrough, ...records.map((r) => r.endedAt)].filter((x): x is string => !!x).sort().at(-1);
    if (records.length === 0 || (before && through === before.callsThrough)) return before;
    const { files, manifest } = await keptOf(store, id);
    const entries = mergedEntries(manifest?.entries ?? [], await callEntries(store, records, files));
    return keep({ id, kind: 'daily', day, at: dayEnd(day), writtenAt: now(), ended: true, ...(through ? { callsThrough: through } : {}) }, files, entries, { version: 1, kind: 'daily', day });
  }

  const write = (jobId: string, fresh?: ArchiveSession): Promise<TranscriptArchive | undefined> => serial(jobArchiveId(jobId), () => writeJob(jobId, fresh));
  const day = (d: string): Promise<TranscriptArchive | undefined> => serial(dailyArchiveId(d), () => writeDay(d));
  return {
    write, day,
    async pass() {
      let written = 0, pruned = 0;
      const at = o.clock.now(), since = watermark;
      watermark = at.toISOString();
      const one = async (what: string, run: () => Promise<TranscriptArchive | undefined>): Promise<TranscriptArchive | undefined> => {
        try { const a = await run(); if (a) written += 1; return a; } catch (e) { warn(`hopper: the transcript archive of ${what} was not written: ${message(e)}`); return undefined; }
      };
      try {
        // The jobs that ended, and those whose archive was written before they ended: their archive written once more.
        const endedIds = store.events.between([...JOB_ENDS], new Date(at.getTime() - ARCHIVE_WINDOW_MS).toISOString()).flatMap((e) => (e.jobId ? [e.jobId] : []));
        const done = store.transcriptArchives.ended([...new Set(endedIds)]);
        const due = new Set([...endedIds.filter((id) => !done.has(id) && !empty.has(id)), ...store.transcriptArchives.open().map((a) => a.jobId!)]);
        // A call made for a job that ended after its archive was written: added to it.
        const late = store.agentCalls.jobsEndedSince(since);
        for (const id of late) if (id && (store.transcriptArchives.get(jobArchiveId(id))?.ended || done.has(id))) due.add(id);
        for (const id of due) {
          const job = store.jobs.get(id);
          if (job && !TERMINAL_STATUSES.includes(job.status)) continue;
          if (!await one(`job ${id}`, () => write(id))) empty.add(id);
        }
        // The supporting calls that name no job: the last two days, once each ended.
        for (const back of [2, 1]) { const d = dayOf(new Date(at.getTime() - back * 86_400_000)); await one(`day ${d}`, () => day(d)); }
        const kept = agentCallSettingsOf(store.settings.getAgentCalls());
        pruned = store.transcriptArchives.prune(archiveRetentionCut(kept.archiveRetentionDays, at));
        // The audit read log's retention sweep (issue #3323): the only removal of its entries.
        store.auditReads.prune(readLogRetentionCut(kept.readLogRetentionDays, at));
      } catch (e) {
        warn(`hopper: the transcript archive pass failed: ${message(e)}`);
      }
      return { written, pruned };
    },
  };
}

/**
 * The engine's side of the archives: `tick`, the pass at most every ARCHIVE_PASS_MS while this host holds its lease, one at
 * a time; `event`, a job's end: its archive written once more, its session kept and its supporting calls added.
 */
export function engineArchiveHooks(archives: TranscriptArchives, o: { held: () => boolean; stopping: () => boolean; now: () => number }): { tick(): void; event(e: { type: string; jobId?: string | undefined }): void } {
  let at = Number.NEGATIVE_INFINITY, running = false;
  return {
    tick() {
      if (running || o.now() - at < ARCHIVE_PASS_MS || !o.held()) return;
      at = o.now(); running = true;
      void archives.pass().finally(() => { running = false; });
    },
    event(e) {
      const jobId = e.jobId;
      if (!jobId || !(JOB_ENDS as readonly string[]).includes(e.type)) return;
      setImmediate(() => {
        if (!o.stopping()) void archives.write(jobId).catch((err: unknown) => console.warn(`hopper: no transcript archive of job ${jobId} at its end: ${message(err)}`));
      });
    },
  };
}
