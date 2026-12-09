// Transcript archives (issue #3320, design.md "Transcript archives"): every agent transcript the hopper keeps, archived with
// its job as one zip — the job agent's own session and its subagents', every supporting call made for the job (from the
// agent-call records, issue #3317), and a manifest with each entry's caller, callee, class, times, tokens and cost. Supporting
// calls with no job go into a daily archive of the user. An archive lives apart from the checkpoints, so their 7-day cleanup
// leaves it; it goes only past its own retention, a knob in Settings. Pure: the zip is made in src/transcript-archives/.
import type { AgentCallCallee, AgentCallCaller, AgentCallClass, AgentCallDialogue, AgentCallOutcome, AgentCallUse } from './agent-calls.ts';
import { parseTranscript, type TranscriptTurn } from './transcript.ts';

/** A job's archive, or a day's: the supporting calls of that day (UTC) that name no job. */
export type TranscriptArchiveKind = 'job' | 'daily';

/**
 * What an entry is: `session`, the job agent's own session log; `subagents`, its subagents' logs; `call`, one supporting
 * call's dialogue (`{ turns }`); `run`, another job's run that acted on this job (a watcher run): no file here, its own
 * archive holds it (`jobId`).
 */
export type TranscriptArchiveEntryKind = 'session' | 'subagents' | 'call' | 'run';

/**
 * One manifest row. `path`: the file in the zip (absent for a `run`). `readAt`: when a session was read. `callId`: the
 * agent-call record. `use`: tokens and cost, where known.
 */
export interface TranscriptArchiveEntry {
  path?: string; kind: TranscriptArchiveEntryKind; class: AgentCallClass; caller: AgentCallCaller; callee: AgentCallCallee;
  startedAt?: string; endedAt?: string; readAt?: string; outcome?: AgentCallOutcome; callId?: string; jobId?: string; use?: AgentCallUse; truncated?: true;
}

/** The manifest, `manifest.json` in the zip. */
export interface TranscriptArchiveManifest { version: 1; kind: TranscriptArchiveKind; jobId?: string; day?: string; writtenAt: string; entries: TranscriptArchiveEntry[] }

/**
 * An archive as kept, without its zip. `at`: what its retention counts from — its job's end (its last write while the job
 * did not end), or the end of its day. `ended`: written after its job ended (a daily one: after its day). `callsThrough`:
 * the latest end of a call it holds: a call that ends after it adds to the archive.
 */
export interface TranscriptArchive {
  id: string; kind: TranscriptArchiveKind; jobId?: string; day?: string; at: string; writtenAt: string; ended: boolean;
  callsThrough?: string; bytes: number; entries: number;
}

/** An archive's contents as read (`POST /ui/api/jobs/:id/transcript-archive`): the archive and its manifest's rows. */
export interface TranscriptArchiveView { archive: TranscriptArchive; entries: TranscriptArchiveEntry[] }

/** One entry read as turns, a page at a time, with its manifest row. */
export interface TranscriptArchiveEntryPage { entry: TranscriptArchiveEntry; total: number; start: number; turns: TranscriptTurn[] }

export interface TranscriptArchiveRepository {
  /** Keeps the archive, in place of the one of its id. */
  put(a: TranscriptArchive, zip: Buffer): void;
  get(id: string): TranscriptArchive | undefined;
  zip(id: string): Buffer | undefined;
  /** The archives of jobs not ended when they were written: the archive pass writes each once more when its job ends. */
  open(): TranscriptArchive[];
  /** Of `jobIds`, those whose archive was written after their job ended. */
  ended(jobIds: readonly string[]): Set<string>;
  /** The daily archives, newest first, at most `limit`. */
  days(limit: number): TranscriptArchive[];
  /** Removes each archive whose `at` is before `before`: the retention sweep, the only removal. Answers how many. */
  prune(before: string): number;
}

export const jobArchiveId = (jobId: string): string => `job:${jobId}`;
export const dailyArchiveId = (day: string): string => `daily:${day}`;
/** A day as the archives name it: `YYYY-MM-DD`, UTC. */
export const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const dayOf = (at: string | Date): string => (typeof at === 'string' ? new Date(at) : at).toISOString().slice(0, 10);
/** The first instant of the day after `day`. */
export const dayEnd = (day: string): string => new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString();

export const MANIFEST_PATH = 'manifest.json';
export const SESSION_PATH = 'job/session.jsonl';
export const SUBAGENTS_PATH = 'job/subagents.jsonl';
/** A supporting call's file: by its start, its subsystem and its record id, so the names sort by time and never clash. */
export function callPath(c: { startedAt: string; caller: AgentCallCaller; id: string }): string {
  const subsystem = c.caller.subsystem.replace(/[^A-Za-z0-9._-]/g, '_');
  return `calls/${c.startedAt.replace(/[:.]/g, '-')}-${subsystem}-${c.id}.json`;
}

/** The entries of an archive written again: those kept before, then the new ones, a new one in place of a kept one of its path or call. */
export function mergedEntries(kept: readonly TranscriptArchiveEntry[], fresh: readonly TranscriptArchiveEntry[]): TranscriptArchiveEntry[] {
  const keyOf = (e: TranscriptArchiveEntry): string => e.path ?? `${e.kind}:${e.callId ?? e.jobId ?? ''}`;
  const out = new Map<string, TranscriptArchiveEntry>();
  for (const e of [...kept, ...fresh]) out.set(keyOf(e), e);
  const order = (e: TranscriptArchiveEntry): string => `${e.class === 'job' ? 0 : 1}${e.startedAt ?? e.readAt ?? ''}${e.path ?? ''}`;
  return [...out.values()].sort((a, b) => order(a).localeCompare(order(b)));
}

/** The time before which an archive is past its retention. */
export const archiveRetentionCut = (days: number, now: Date): string => new Date(now.getTime() - days * 86_400_000).toISOString();

/** An entry's text read as turns: a session log as the transcript reads it (a subagents' log with its subagents' lines), a call's dialogue as kept. */
export function entryTurns(entry: TranscriptArchiveEntry, text: string): TranscriptTurn[] {
  if (entry.kind === 'call') return (JSON.parse(text) as AgentCallDialogue).turns;
  return parseTranscript(text, { sidechain: entry.kind === 'subagents' });
}
