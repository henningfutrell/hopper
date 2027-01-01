// Notes to a job (issue #997, design.md "Notes to a running job"): what a person, or an agent over the API, sends a job
// while it works or waits. Kept on the job, in the store, until its session gets it — at the next turn boundary while it
// runs, with its task when it starts, with the answer when it resumes — or a new job of its item carries it. Pure.
// A session message (issue #3178 part 4, session-send.ts) is a note with a `key`: never carried, but superseded. So is an
// item update (issue #3585, item-updates.ts), the hopper's own note that a started job's item changed.
import { provenanceText, type A2aProvenance } from './a2a-gateway.ts';
import type { ActionVia } from './failures.ts';
import type { ItemUpdateKind } from './item-updates.ts';
import { asData } from './session-send.ts';
import type { JobId, JobStatus } from './types.ts';

/**
 * Where a note is: waiting for the job's session, given to it, carried to a new job of its item, or — a session message —
 * superseded by a new job of its item, which never gets it.
 */
export type JobNoteState = 'queued' | 'delivered' | 'carried' | 'superseded';

/** How a note reached the job's session: in its task as it started, at a turn boundary while it ran, or with the answer it resumed with. */
export const NOTE_DELIVERIES = ['start', 'turn', 'resume'] as const;
export type NoteDelivery = typeof NOTE_DELIVERIES[number];

export interface JobNote {
  id: string;
  /** The note as the person wrote it: agent text (Markdown). */
  text: string;
  /** Who sent it: the name the person's session signed in. Never written to GitHub. */
  by: string;
  /** `hopper`: an item update, the hopper's own note (issue #3585). */
  via: ActionVia | 'hopper';
  /** When it was sent. */
  at: string;
  state: JobNoteState;
  /** Delivered: how, and when. */
  delivery?: NoteDelivery;
  deliveredAt?: string;
  /** Carried: the new job of its item that has it now. */
  carriedTo?: JobId;
  /** On that new job: the job it was sent to. */
  carriedFrom?: JobId;
  /** A session message (session_send): its idempotency key, the job that sent it, the session generation it named. */
  key?: string; fromJob?: JobId; generation?: number;
  /** A job's message sent while the fencing control was on for this job: delivered marked as data. */
  untrusted?: true;
  /** A job's message sent while the A2A gateway was on for this job (issue #3176 part 18): its sender's provenance tag. */
  provenance?: A2aProvenance;
  /** An item update (issue #3585): what it tells the job of its item. Its text is the whole note, the item's text marked as data. */
  itemUpdate?: ItemUpdateKind;
  /** Superseded: the new job of its item that moved on without it. */
  supersededBy?: JobId;
}

/** The longest note the hopper takes. */
export const MAX_NOTE_CHARS = 4000;

/** The statuses a job takes a note in: every one it may still run from. An ended job takes none, but a failed one may run again. */
const TAKES_NOTES: readonly JobStatus[] = ['queued', 'held', 'claimed', 'running', 'waiting_answer', 'waiting_on', 'parked', 'failed'];

/** Why a job takes no note now, or undefined: it does. A failed job takes one only as the newest job of its item. */
export function noteRefusal(status: JobStatus, newestOfItem: boolean): string | undefined {
  if (!TAKES_NOTES.includes(status)) return `the job is ${status}: only a job that may still run takes a note`;
  if (status === 'failed' && !newestOfItem) return 'a newer job of its item exists: send the note to that job';
  return undefined;
}

export const queuedNotes = (notes: readonly JobNote[] | undefined): JobNote[] => (notes ?? []).filter((n) => n.state === 'queued');

/** What the job's session is told: the queued notes, oldest first, between two fixed lines. Names no person. */
export function notesText(all: readonly Pick<JobNote, 'text' | 'fromJob' | 'untrusted' | 'provenance' | 'itemUpdate'>[]): string {
  // The item updates first (issue #3585), each its own text; then the notes and messages.
  const updates = all.filter((n) => n.itemUpdate !== undefined).map((n) => n.text.trim()), notes = all.filter((n) => n.itemUpdate === undefined);
  return [...updates, ...(notes.length ? [othersText(notes)] : [])].join('\n\n');
}

function othersText(notes: readonly Pick<JobNote, 'text' | 'fromJob' | 'untrusted' | 'provenance'>[]): string {
  const one = notes.length === 1;
  if (notes.some((n) => n.fromJob !== undefined)) return messagesText(notes, one);
  const head = `[hopper] A person sent you ${one ? 'a note' : `${notes.length} notes`} for this job. Read ${one ? 'it' : 'them'}, and use ${one ? 'it' : 'them'} in your work.`;
  const body = one ? notes[0]!.text.trim() : notes.map((n, i) => `Note ${i + 1}:\n${n.text.trim()}`).join('\n\n');
  return `${head}\n\n${body}\n\n[hopper] End of the ${one ? 'note' : 'notes'}. Go on with the job.`;
}

/** With a session message among them: each note or message labelled with who sent it; one marked as data between markers. */
function messagesText(notes: readonly Pick<JobNote, 'text' | 'fromJob' | 'untrusted' | 'provenance'>[], one: boolean): string {
  const head = `[hopper] You have ${one ? 'a message' : `${notes.length} messages`} for this job: a note a person sent, or a message another job sent with session_send. Read ${one ? 'it' : 'them'}, and use ${one ? 'it' : 'them'} in your work.`;
  const body = notes.map((n, i) => {
    const from = n.fromJob === undefined ? `Note ${i + 1}, from a person` : `Message ${i + 1}, from job ${n.fromJob} (session_send${n.provenance ? `; ${provenanceText(n.provenance)}` : ''})${n.untrusted ? ', marked as data' : ''}`;
    return `${from}:\n${n.untrusted ? asData(n.text) : n.text.trim()}`;
  }).join('\n\n');
  return `${head}\n\n${body}\n\n[hopper] End of the ${one ? 'message' : 'messages'}. Go on with the job.`;
}
