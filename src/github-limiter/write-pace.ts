// The write pace (issue #3405 part 3, design.md "The shared rate limiter"): GitHub's secondary rate limit refuses a burst
// of writes — more than 80 content-generating requests a minute, or many at the same time. After a restart, the writes of
// intake (the GitHub outbox), reports and tends that a stopped hopper left all go at once, and trip it. Each credential's
// writes take a slot of a token bucket: WRITE_BURST go at once, then one each WRITE_GAP_MS — 40 a minute, at most 60 in
// the first minute. A write with no token left waits for its slot, in the order the writes came. Reads are not paced:
// the primary rate limit spaces them. Pure arithmetic on the clock it is given.

/** Writes of one credential that go at once. */
export const WRITE_BURST = 20;
/** The time between two writes of one credential once the burst is spent, in ms. */
export const WRITE_GAP_MS = 1500;

export interface WritePace {
  /**
   * The wait before a write of `credential` may go at `now`, in ms. The write takes its slot, unless the wait is longer
   * than `limit`: then nothing is taken, and the caller does not make the write.
   */
  take(credential: string, now: number, limit?: number): number;
}

export function createWritePace(): WritePace {
  // Per credential, the time the bucket was last empty: the tokens at `now` are (now - empty) / WRITE_GAP_MS, at most
  // WRITE_BURST. A write moves it one gap on; a time after `now` is the wait.
  const empty = new Map<string, number>();
  return {
    take(credential, now, limit = Infinity) {
      const full = now - WRITE_BURST * WRITE_GAP_MS;
      const next = Math.max(empty.get(credential) ?? full, full) + WRITE_GAP_MS;
      const wait = Math.max(0, next - now);
      if (wait > limit) return wait;
      empty.set(credential, next);
      return wait;
    },
  };
}

/** Whether a call is a write: any method but GET and HEAD, but a GraphQL call only when it is a mutation. */
export function isWrite(method: string, resource: string, body: unknown): boolean {
  if (method === 'GET' || method === 'HEAD') return false;
  if (resource !== 'graphql') return true;
  const query = typeof body === 'object' && body !== null ? (body as { query?: unknown }).query : undefined;
  return typeof query === 'string' && /^\s*mutation\b/.test(query);
}
