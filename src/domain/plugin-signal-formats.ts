// A Signal format kept by a plugin (issue #3294 part 6, design.md "The Signal format role"): the `signal-format` role. A
// Signal format says how a signed webhook's deliveries are signed and what their body is: the header of its signature, who
// makes the signing secret, the signature check, and a read of the body into a delivery, a skip, an answer the provider asked
// for, or an error. The nine formats of issue #3164 are bundled plugins of this role, each named after its format; a
// `signed-webhook` job source's `format` names the instance its deliveries go through. A format is synchronous and does no
// I/O: the route answers the provider at once. The hopper bounds each answer, so a plugin cannot keep a Signal out of
// bounds. Pure.
import { signalDelivery } from './signal-webhook.ts';
import type { FormatRead, Headers } from './signal-format-parts.ts';

export type { FormatRead, Headers } from './signal-format-parts.ts';

/** The port of the `signal-format` role. */
export interface SignalFormatPlugin {
  name: string;
  /** The header (lower case) that carries the signature, or the token. */
  header: string;
  /** Who makes the signing secret: the hopper (made and shown once), or the provider (an admin sets it). */
  secretFrom: 'hopper' | 'provider';
  /** Whether the signature holds. `at`: the delivery's headers and the time now (a signed timestamp must be fresh). Only `true` holds. */
  signed(secret: string, body: Buffer, signature: string | undefined, at?: { headers: Headers; now: Date }): boolean;
  /** The body, as JSON, read into a delivery, a skip, an answer or an error. `secret`: the signing secret, for a URL check answered with its HMAC. */
  read(json: unknown, headers: Headers, secret?: string): FormatRead;
  /** The answer to a kept delivery when the provider shows it (Teams shows it in the channel), answered 200. */
  acknowledge?(kept: { replayed: boolean }): Record<string, unknown> | undefined;
}

/** A Signal format's signature header: an HTTP header name in lower case. */
export const SIGNAL_FORMAT_HEADER = /^[a-z0-9][a-z0-9-]{0,99}$/;
/** The longest skip or error text, and the largest answer (as JSON), a format gives. */
export const MAX_SIGNAL_FORMAT_TEXT = 1000;
export const MAX_SIGNAL_FORMAT_ANSWER = 10_000;

/** Why `f` is no Signal format the hopper can run; undefined: it is one. */
export function signalFormatProblem(f: SignalFormatPlugin): string | undefined {
  if (typeof f.header !== 'string' || !SIGNAL_FORMAT_HEADER.test(f.header)) return 'its header is no HTTP header name in lower case';
  if (f.secretFrom !== 'hopper' && f.secretFrom !== 'provider') return 'its secretFrom is neither hopper nor provider';
  if (typeof f.signed !== 'function' || typeof f.read !== 'function') return 'it has no signed or no read';
  if (f.acknowledge !== undefined && typeof f.acknowledge !== 'function') return 'its acknowledge is no function';
  return undefined;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '' && v.length <= MAX_SIGNAL_FORMAT_TEXT;

/** A read's answer within bounds (a delivery parsed again), or why it is none. */
export function boundedRead(v: unknown): FormatRead | { problem: string } {
  if (!isObject(v)) return { problem: 'no object' };
  const keys = Object.keys(v);
  if (keys.length !== 1) return { problem: 'not one of delivery, skip, answer or error' };
  if ('delivery' in v) {
    const parsed = signalDelivery.safeParse(v.delivery);
    return parsed.success ? { delivery: parsed.data } : { problem: `a delivery out of bounds: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'delivery'}: ${i.message}`).join('; ')}` };
  }
  if ('skip' in v) return text(v.skip) ? { skip: v.skip as string } : { problem: `a skip whose text is not 1-${MAX_SIGNAL_FORMAT_TEXT} characters` };
  if ('error' in v) return text(v.error) ? { error: v.error as string } : { problem: `an error whose text is not 1-${MAX_SIGNAL_FORMAT_TEXT} characters` };
  if ('answer' in v) {
    if (!isObject(v.answer)) return { problem: 'an answer that is no object' };
    let json: string;
    try { json = JSON.stringify(v.answer); } catch { return { problem: 'an answer that is no JSON' }; }
    if (json.length > MAX_SIGNAL_FORMAT_ANSWER) return { problem: `an answer larger than ${MAX_SIGNAL_FORMAT_ANSWER} characters` };
    return { answer: JSON.parse(json) as Record<string, unknown> };
  }
  return { problem: 'not one of delivery, skip, answer or error' };
}
