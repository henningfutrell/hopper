// HTTP to the daemon. Reads are GETs, open on loopback and carrying the UI session header across
// the LAN; mutations only through POST /ui/api/* with JSON and that header (design.md "UI session
// and mutations", "Reaching the UI across the LAN"). Every answer is checked to be this page's hopper's before it is
// read (issue #1295, lib/instance.ts): another hopper's is dropped, and nothing more is sent to it.
import type { SessionView } from '@/model/wire';
import { checkInstance, INSTANCE_HEADER, refuseOtherHopper } from './instance';

const TOKEN_KEY = 'jh_session';

export const readToken = (): string | null => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
export const clearToken = (): void => { try { localStorage.removeItem(TOKEN_KEY); } catch { /* storage blocked: stay logged out */ } };

export class SessionRejected extends Error {}

/** What the store does when the daemon refuses the stored session (issue #439): sign in again. True: the page has a live session. */
let sessionEnded: () => Promise<boolean> = () => Promise.resolve(false);
export const onSessionEnded = (fn: () => Promise<boolean>): void => { sessionEnded = fn; };
let regaining: Promise<boolean> | undefined;
/** Ask the store for a live session, once for every call refused meanwhile. */
export const regainSession = (): Promise<boolean> => (regaining ??= sessionEnded().finally(() => { regaining = undefined; }));

/** The daemon refused the session a call was sent with. */
class SessionRefused extends Error {
  /** The daemon's guard said the session ended; a refused read does not say why. */
  readonly ended: boolean;
  constructor(why: string, ended: boolean) { super(why); this.ended = ended; }
}
const over = (why: string): SessionRejected => { clearToken(); return new SessionRejected(why); };

/**
 * Send a call with the stored session. Refused, it is sent once more when the page has a live session then (issue #3444):
 * one taken again, or the same one. A read refused again fails alone and the session stays; with no live session, or a
 * change the guard refuses again, it is over.
 */
async function withSession<T>(send: (token: string | null) => Promise<T>): Promise<T> {
  if (regaining) await regaining;
  const sent = readToken();
  try {
    return await send(sent);
  } catch (e) {
    if (!(e instanceof SessionRefused)) throw e;
    const kept = readToken();
    // Another call got a new session since this one was sent: only the old one was refused.
    const renewed = kept !== null && kept !== sent;
    if (!renewed && !(await regainSession())) throw over(e.message);
    return send(readToken()).catch((again: unknown) => { throw again instanceof SessionRefused && again.ended ? over(again.message) : again; });
  }
}
/** A live session whose role is short of what the mutation needs: the session stays. */
export class RoleRefused extends Error {}

/** How long a read waits for its whole answer before it fails (issue #1182): a stalled read is an error, never a wait without end. */
export const READ_TIMEOUT_MS = 15_000;

/** A read that got no whole answer in its time. */
export class ReadTimedOut extends Error {}

/**
 * A read. It fails with ReadTimedOut when the answer is not all in after `timeoutMs`; `signal` cancels it, and then it
 * fails with the AbortError fetch throws.
 */
export function get<T>(path: string, o: ReadOptions = {}): Promise<T> {
  return withSession((token) => read<T>(path, token, o));
}

interface ReadOptions { signal?: AbortSignal; timeoutMs?: number }

async function read<T>(path: string, token: string | null, { signal, timeoutMs = READ_TIMEOUT_MS }: ReadOptions): Promise<T> {
  refuseOtherHopper();
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  const cancel = () => ctrl.abort();
  if (signal?.aborted) ctrl.abort(); else signal?.addEventListener('abort', cancel);
  try {
    const res = await fetch(path, { signal: ctrl.signal, ...(token ? { headers: { 'x-hopper-session': token } } : {}) });
    checkInstance(res.headers.get(INSTANCE_HEADER));
    const body = await res.json().catch((e: unknown) => { if (ctrl.signal.aborted) throw e; return {}; });
    // Across the LAN a read needs a live session: 401 with one sent means it ended.
    if (res.status === 401 && token) throw new SessionRefused(body.error || 'session ended', false);
    if (!res.ok) throw new Error(body.error || `${res.status} ${path}`);
    return body as T;
  } catch (e) {
    if (timedOut) throw new ReadTimedOut(`no answer in ${Math.round(timeoutMs / 1000)} s`);
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

/**
 * A read saved as a file (issue #2840: an export): the answer, with the session header as every read, handed to the
 * browser to save under the name its `content-disposition` gives, else `fallback`.
 */
export async function download(path: string, fallback: string): Promise<void> {
  refuseOtherHopper();
  const token = readToken();
  const res = await fetch(path, token ? { headers: { 'x-hopper-session': token } } : {});
  checkInstance(res.headers.get(INSTANCE_HEADER));
  if (!res.ok) throw new Error((await res.json().catch(() => ({})) as { error?: string }).error || `${res.status} ${path}`);
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallback;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** A mutation; `signal` cancels it (the request closes, and the daemon ends what it ran for it), failing with fetch's AbortError. */
export function post<T = unknown>(path: string, body: unknown = {}, o: { signal?: AbortSignal } = {}): Promise<T> {
  return withSession((token) => change<T>(path, token, body, o));
}

async function change<T>(path: string, token: string | null, body: unknown, { signal }: { signal?: AbortSignal }): Promise<T> {
  refuseOtherHopper();
  const res = await fetch(path, {
    method: 'POST', ...(signal ? { signal } : {}),
    headers: { 'content-type': 'application/json', 'x-hopper-session': token ?? '' },
    body: JSON.stringify(body),
  });
  checkInstance(res.headers.get(INSTANCE_HEADER));
  const out = await res.json().catch(() => ({}));
  // Only the session guard's own refusal ends the session (issue #696): a 403 or 503 for anything else — Access denied,
  // OpenFGA down — is that change failing, and the person stays signed in.
  if (res.status === 403 && out.session === 'ended') throw new SessionRefused(out.error || 'session rejected', true);
  if (res.status === 403 && out.needs) throw new RoleRefused(out.error);
  if (!res.ok) throw new Error(out.error || `${res.status} ${path}`);
  return out as T;
}

/** A login code as a link per LAN name, for another device: `keep` again while it is live, else a fresh one. */
export const deviceLinks = (keep?: string) => post<{ links: string[] }>('/ui/api/device-link', keep === undefined ? {} : { keep });

/** The session the stored token names (or none), and the ways to sign in. Throws only when the daemon is unreachable. */
export async function readSession(): Promise<SessionView> {
  refuseOtherHopper();
  const token = readToken();
  const res = await fetch('/ui/api/session', token ? { headers: { 'x-hopper-session': token } } : {});
  checkInstance(res.headers.get(INSTANCE_HEADER));
  const out = await res.json().catch(() => ({})) as Partial<SessionView>;
  if (!res.ok || !out.signIn) throw new Error(`${res.status} /ui/api/session`);
  // Only the token this asked with: another tab may have kept a new one since.
  if (out.authenticated !== true && token && readToken() === token) clearToken();
  return out as SessionView;
}
