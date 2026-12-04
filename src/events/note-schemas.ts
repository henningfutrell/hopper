// Payload schemas of notes to a job (issue #997, design.md "Notes to a running job"), split from schemas.ts for its line
// budget: a note sent, the notes typed into the job's session (how), the notes carried to a new job of its item; a
// session message sent (issue #3178 part 4, session_send), and those a new job of its item superseded.
import { z } from 'zod';
import { ACTION_VIAS, NOTE_DELIVERIES } from '../domain/types.ts';
import { a2aLevel } from './security-controls-schemas.ts';

const strict = z.strictObject;
const noteIds = z.array(z.string()).min(1);

export const NOTE_EVENT_SCHEMAS = {
  'job.note_added': strict({ noteId: z.string(), text: z.string(), person: z.string(), via: z.enum(ACTION_VIAS) }),
  'job.note_delivered': strict({ noteIds, delivery: z.enum(NOTE_DELIVERIES) }),
  'job.note_carried': strict({ noteIds, nextJobId: z.string() }),
  'job.session_message_added': strict({
    noteId: z.string(), key: z.string(), person: z.string(), via: z.enum(ACTION_VIAS), fromJob: z.string().optional(),
    generation: z.number().int().nonnegative().optional(), untrusted: z.literal(true).optional(), wake: z.boolean(),
    provenance: strict({ fromJob: z.string(), level: a2aLevel, repo: z.string().optional() }).optional(),
  }),
  'job.session_message_superseded': strict({ noteIds, nextJobId: z.string() }),
};
