// What one operator action is (issue #374, design.md "Operator actions from the CLI"): the UI call it makes, and the
// refusal a bad call is, and how a call is sent to the daemon (with a session's headers, or a grant's API token, issue
// #1138) and its answer printed. Shared by the operator CLI and its command modules.
import { writeFileSync } from 'node:fs';
import type { UiRole } from './domain/types.ts';

/** A refusal: the message, exit 2. */
export class OperatorRefusal extends Error {}

/**
 * A POST of `body`, or, without one, a GET whose answer `pick` narrows; `body` may ask the daemon first (`send`). `post`: a
 * POST whose path is found first too (`path` is then the route's pattern). `exit`: the exit code the answer gives, for a
 * script that checks it (default 0). `as`: who the CLI's own session names as the person who acts (issue #2220); it gives
 * no role or permission of theirs. `raw`: a text answer (a CSV) is printed as it is, not as JSON (issue #2861). `save`: a
 * zip answer is written to this file, and its size printed (issue #3320, a transcript archive).
 */
export interface Call {
  role: UiRole; path: string; body?: (get: Getter) => Promise<unknown>; post?: (get: Getter) => Promise<{ path: string; body: unknown }>;
  pick?: (answer: unknown) => unknown; exit?: (answer: unknown) => number; as?: string; raw?: boolean; save?: string;
  /** Reads only, many GETs on the same session (issue #3403, `job show`): their result is the answer, `pick` narrows it. */
  gather?: (get: Getter) => Promise<unknown>;
  /** Made again and again until stopped (issue #3076, `usage pull --follow`): `wait()` ms after each answer, then `next()`. */
  follow?: { wait(): number; next(): Call };
  /** A refusal's message as printed (issue #3577, `job pick-up`): it may add the flag that confirms the call. */
  refused?: (message: string) => string;
}
/** A GET of `path`, or with `body` a POST, on the same session. */
export type Getter = (path: string, body?: unknown) => Promise<unknown>;

export const usage = (line: string): OperatorRefusal => new OperatorRefusal(`usage: hopper ${line}`);

/** The call on the daemon, its answer printed; the exit code the call gives it. */
export async function perform(call: Call, send0: Getter, io: { out(text: string): void }): Promise<number> {
  const send: Getter = call.refused ? async (path, body) => {
    try { return await send0(path, body); } catch (e) { throw e instanceof OperatorRefusal ? new OperatorRefusal(call.refused!(e.message)) : e; }
  } : send0;
  const post = call.post ? await call.post(send) : undefined;
  const answer = call.gather ? await call.gather(send) : post ? await send(post.path, post.body) : call.body ? await send(call.path, await call.body(send)) : await send(call.path);
  if (call.save !== undefined) {
    if (!Buffer.isBuffer(answer)) throw new Error('the hopper answered no zip');
    try { writeFileSync(call.save, answer); } catch (e) { throw new OperatorRefusal(`${call.save}: ${(e as Error).message}`); }
    io.out(`${JSON.stringify({ saved: call.save, bytes: answer.length }, null, 2)}\n`);
    return 0;
  }
  const shown = call.pick ? call.pick(answer) : answer;
  io.out(call.raw && typeof shown === 'string' ? shown : `${JSON.stringify(shown, null, 2)}\n`);
  return call.exit ? call.exit(answer) : 0;
}

/**
 * The call, and while it follows (`follow`) the next one after its wait, each by `once` — which opens a new session for
 * it, as a CLI session lasts minutes —, until the process is stopped. The exit code of the last.
 */
export async function performFollowing(call: Call, once: (c: Call) => Promise<number>, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<number> {
  for (let c = call; ;) {
    const code = await once(c);
    if (!c.follow || code !== 0) return code;
    await sleep(c.follow.wait());
    c = c.follow.next();
  }
}

/** A GET of `path`, or with `body` a JSON POST, to the daemon with these headers; a refusal is an OperatorRefusal. */
export function sender(url: URL, headers: Record<string, string>): Getter {
  return async (path, body) => {
    let res: Response;
    try {
      res = await fetch(new URL(path, url), {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (e) {
      throw new Error(`no hopper answers at ${url.origin} (${(e as Error).message}): is the daemon running? --url names it`, { cause: e });
    }
    // A zip (issue #3320) is its bytes.
    if (res.ok && res.headers.get('content-type')?.startsWith('application/zip')) return Buffer.from(await res.arrayBuffer());
    const text = await res.text();
    let parsed: unknown;
    try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = text; }
    if (res.ok) return parsed;
    const why = (parsed as { error?: string } | undefined)?.error ?? text;
    if (res.status >= 400 && res.status < 500) throw new OperatorRefusal(`refused (${res.status}): ${why}`);
    throw new Error(`the hopper failed (${res.status}): ${why}`);
  };
}
