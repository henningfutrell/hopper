// The A2A provenance gateway (issue #3176 part 18, design.md "The A2A provenance gateway"). Pure. A peer agent's call is a
// running job's act on another job of its user: a session message (session_send), a park or a pick-up (`/job/park`). With
// the `a2aGateway` security control on for the target's work, each one carries a provenance tag (the sending job, its
// verified trust level, its repository) and is refused when the sender's level is below the target's, or either level
// does not verify: an untrusted peer cannot reach a privileged job. A job that got a peer's message learns into shared
// memory only for a person to promote. Off, nothing here runs.
import { atLeast, type TrustLevel } from './trust-stamp.ts';
import type { JobId } from './types.ts';

/** The peer acts the gateway checks. */
export const A2A_ACTS = ['session_send', 'park', 'pick-up'] as const;
export type A2aAct = typeof A2A_ACTS[number];

/** A peer's provenance tag: the job that acts, its verified trust level (`none`: its stamp does not verify), its repository. */
export interface A2aProvenance { fromJob: JobId; level: TrustLevel | 'none'; repo?: string }

/** Why the gateway refuses a peer at `from` acting on a job at `to` (undefined: a stamp that does not verify), or undefined: it lets it. */
export function a2aRefusal(from: TrustLevel | undefined, to: TrustLevel | undefined): string | undefined {
  if (from === undefined) return 'the sending job\'s trust stamp does not verify: the A2A gateway lets it reach no job';
  if (from === 'quarantined') return 'the sending job is quarantined: the A2A gateway lets it reach no job';
  if (to === undefined) return 'the target job\'s trust stamp does not verify: the A2A gateway lets no peer reach it';
  if (!atLeast(from, to)) return `the sending job is at trust level ${from}, below the target's ${to}: a peer reaches no job of a higher trust level`;
  return undefined;
}

/** The provenance tag of `job` at its verified level. */
export function provenanceOf(job: { id: JobId; source?: { repo?: string | undefined } | undefined }, level: TrustLevel | undefined): A2aProvenance {
  const repo = job.source?.repo?.toLowerCase();
  return { fromJob: job.id, level: level ?? 'none', ...(repo ? { repo } : {}) };
}

/** The tag in words, for the target's session. */
export const provenanceText = (p: A2aProvenance): string =>
  `provenance: job ${p.fromJob}, trust level ${p.level}${p.repo ? `, repository ${p.repo}` : ''}`;

/** Whether a job got a session message from another job (a peer's input). */
export const peerInput = (job: { notes?: readonly { state: string; fromJob?: JobId | undefined }[] | undefined }): boolean =>
  (job.notes ?? []).some((n) => n.fromJob !== undefined && n.state === 'delivered');
