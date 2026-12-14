// A checkpoint's parts scrubbed of secrets (issue #921), off the event loop (issue #1154): an agent session's log may be
// tens of MiB, and unpacking it, masking it line by line and packing it again held the hopper's one event loop for
// seconds, every CHECKPOINT_EVERY_MS for each job at work. The scrub runs in a worker thread of its own
// (checkpoint-scrub-worker.ts), one a checkpoint, which ends with it. The same unpack counts the session's token use
// (issue #2302, the token ledger): counts only, read before the scrub, so a mask never hides a count. The session's subagent
// logs are counted with it, and kept only in the job's transcript archive (issue #3320), scrubbed as the session is.
import { Worker } from 'node:worker_threads';
import { gunzipSync, gzipSync } from 'node:zlib';
import { sessionTokenUse, type SessionTokenUse } from '../domain/token-usage.ts';
import { finalAnswer } from '../domain/transcript.ts';
import { maskHeld, scrubPatch, scrubSessionLog } from '../secrets/mask.ts';

/** The most a scrubbed part may grow to once unpacked: a checkpoint is at most 10 MiB compressed. */
const MAX_UNPACKED = 512 * 1024 * 1024;

/**
 * A checkpoint's parts, each gzip: the patch of the work not pushed, and the agent session's log when there is one; with
 * the session's token use once scrubbed (`use`).
 */
export interface CheckpointParts { patch: Buffer; session?: Buffer; subagents?: Buffer; use?: SessionTokenUse; answer?: string }

/**
 * What a scrub is given: the parts, and the values of the vault secrets delivered to the job (issue #1957), masked by
 * value. `countOnly`: only the session's token use is wanted, nothing scrubbed or kept. `archive`: the read as a run ends for
 * the job's transcript archive (issue #3320): the session and its subagents' logs scrubbed too, no patch. `answer`: the
 * agent's final answer too (`finalAnswer`, issue #3328), masked as a scrubbed session is.
 */
export interface ScrubAsk { patch: Uint8Array; session?: Uint8Array | undefined; subagents?: Uint8Array | undefined; held?: readonly string[] | undefined; countOnly?: boolean; archive?: boolean; answer?: boolean }

const unpacked = (gz: Uint8Array, encoding: BufferEncoding): string => gunzipSync(gz, { maxOutputLength: MAX_UNPACKED }).toString(encoding);

/** The parts scrubbed here, on the calling thread: what the worker runs. A `countOnly` ask answers an empty patch and the use. */
export function scrubParts(t: ScrubAsk): CheckpointParts {
  const held = t.held ?? [];
  const log = t.session ? unpacked(t.session, 'utf8') : undefined;
  // A subagent's message ids are its own; one it shares with the session counts once.
  const use = log !== undefined ? { use: sessionTokenUse(t.subagents ? `${log}\n${unpacked(t.subagents, 'utf8')}` : log) } : {};
  const said = t.answer && log !== undefined ? finalAnswer(log) : undefined;
  const answer = said !== undefined ? { answer: maskHeld(said, held) } : {};
  if (t.countOnly) return { patch: Buffer.alloc(0), ...use, ...answer };
  const scrubbed = (text: string): Buffer => gzipSync(Buffer.from(scrubSessionLog(text, held), 'utf8'));
  if (t.archive) return { patch: Buffer.alloc(0), ...(log !== undefined ? { session: scrubbed(log) } : {}), ...(t.subagents ? { subagents: scrubbed(unpacked(t.subagents, 'utf8')) } : {}), ...use, ...answer };
  // `latin1` keeps a patch's bytes as they were.
  const patch = gzipSync(Buffer.from(scrubPatch(unpacked(t.patch, 'latin1'), held), 'latin1'));
  return { patch, ...(log !== undefined ? { session: scrubbed(log) } : {}), ...use, ...answer };
}

const asBuffer = (u: Uint8Array): Buffer => Buffer.from(u.buffer, u.byteOffset, u.byteLength);

/** The parts scrubbed in a worker thread; rejects with the worker's error. */
export function scrubCheckpoint(t: Omit<CheckpointParts, 'use' | 'answer'> & Pick<ScrubAsk, 'subagents' | 'held' | 'countOnly' | 'archive' | 'answer'>): Promise<CheckpointParts> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./checkpoint-scrub-worker.ts', import.meta.url), { workerData: t });
    let answered = false;
    worker.once('message', (m: { patch: Uint8Array; session?: Uint8Array; subagents?: Uint8Array; use?: SessionTokenUse; answer?: string } | { error: string }) => {
      answered = true;
      if ('error' in m) reject(new Error(m.error));
      else resolve({ patch: asBuffer(m.patch), ...(m.session ? { session: asBuffer(m.session) } : {}), ...(m.subagents ? { subagents: asBuffer(m.subagents) } : {}), ...(m.use ? { use: m.use } : {}), ...(m.answer !== undefined ? { answer: m.answer } : {}) });
    });
    worker.once('error', (e) => { answered = true; reject(e); });
    worker.once('exit', (code) => { if (!answered) reject(new Error(`the checkpoint's scrub ended with code ${code} and no answer`)); });
  });
}
