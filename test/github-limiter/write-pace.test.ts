// The write pace of the shared rate limiter (issue #3405 part 3): after a restart, the GitHub writes of intake, reports
// and tends that a stopped hopper left go at once, and a backlog trips GitHub's secondary rate limit. The limiter paces
// every write of one credential: a burst of WRITE_BURST goes at once, then one each WRITE_GAP_MS. Reads are not paced. A
// GitHub that gives no rate-limit headers (one with no limit, as the test fakes) paces nothing. The clock is the test's.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { GitHubRateLimited, WRITE_BURST, WRITE_GAP_MS, createGitHubLimiter } from '../../src/github-limiter/limiter.ts';
import { makeRequest } from '../../src/sources/github/http/http.ts';

const servers: Server[] = [];
afterEach(async () => { for (const s of servers.splice(0)) await new Promise((r) => s.close(r)); });

/** A fake GitHub that notes the test's clock at each call, by method; with `limited`, it gives rate-limit headers. */
async function setup(limited = true) {
  const clock = { t: 0 };
  const calls: { method: string; at: number }[] = [];
  const waits: number[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    calls.push({ method: req.method ?? '', at: clock.t });
    const rate = limited ? { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4000', 'x-ratelimit-reset': '3600', 'x-ratelimit-resource': 'core' } : {};
    res.writeHead(200, { 'content-type': 'application/json', ...rate });
    res.end('{}');
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  const limiter = createGitHubLimiter({
    now: () => clock.t,
    // Waits run side by side: each ends at its own time, and the clock never goes back.
    sleep: async (ms) => { waits.push(ms); const until = clock.t + ms; await Promise.resolve(); clock.t = Math.max(clock.t, until); },
  });
  const base = `http://127.0.0.1:${port}`;
  const req = makeRequest(base, limiter);
  const auth = { authorization: 'token t1' };
  const label = (n: number, token = 't1') => req('POST /repos/{owner}/{repo}/issues/{n}/labels', { owner: 'o', repo: 'r', n, labels: ['hopper'], headers: { authorization: `token ${token}` } });
  const read = (n: number) => req('GET /repos/{owner}/{repo}/issues/{n}', { owner: 'o', repo: 'r', n, headers: auth });
  const graphql = (query: string) => req('POST /graphql', { query, headers: auth });
  const deferring = makeRequest(base, limiter, { deferAfterMs: WRITE_GAP_MS / 2 });
  const labelDeferring = (n: number) => deferring('POST /repos/{owner}/{repo}/issues/{n}/labels', { owner: 'o', repo: 'r', n, labels: ['hopper'], headers: auth });
  return { clock, calls, waits, limiter, label, read, graphql, labelDeferring };
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe('the write pace of the shared rate limiter (issue #3405 part 3)', () => {
  it('a backlog of writes goes a burst at once, then one each gap', async () => {
    const { calls, waits, label } = await setup();
    await Promise.all(range(WRITE_BURST + 5).map((n) => label(n)));
    expect(calls).toHaveLength(WRITE_BURST + 5);
    expect(waits.sort((a, b) => a - b)).toEqual(range(5).map((i) => i * WRITE_GAP_MS));
  });

  it('the burst fills again with time', async () => {
    const { clock, calls, label } = await setup();
    await Promise.all(range(WRITE_BURST).map((n) => label(n)));
    clock.t += WRITE_BURST * WRITE_GAP_MS;
    const from = clock.t;
    await Promise.all(range(WRITE_BURST).map((n) => label(n)));
    expect(calls.slice(WRITE_BURST).every((c) => c.at === from)).toBe(true);
  });

  it('reads and GraphQL queries are not paced; a GraphQL mutation is', async () => {
    const { calls, label, read, graphql } = await setup();
    await Promise.all(range(WRITE_BURST).map((n) => label(n)));
    await Promise.all(range(30).map((n) => read(n)));
    await graphql('query { viewer { login } }');
    expect(calls.every((c) => c.at === 0)).toBe(true);
    await graphql('mutation { addComment(input: {}) { clientMutationId } }');
    expect(calls.at(-1)).toEqual({ method: 'POST', at: WRITE_GAP_MS });
  });

  it('each credential has its own pace', async () => {
    const { calls, label } = await setup();
    await Promise.all(range(WRITE_BURST).map((n) => label(n, 't1')));
    await Promise.all(range(WRITE_BURST).map((n) => label(n, 't2')));
    expect(calls.every((c) => c.at === 0)).toBe(true);
  });

  it('a GitHub with no rate limit paces no write', async () => {
    const { calls, label } = await setup(false);
    await Promise.all(range(WRITE_BURST + 10).map((n) => label(n)));
    expect(calls.every((c) => c.at === 0)).toBe(true);
  });

  it('a write that would wait longer than its caller allows is not made: it says when it may go', async () => {
    const { calls, label, labelDeferring } = await setup();
    await Promise.all(range(WRITE_BURST + 2).map((n) => label(n)));
    const made = calls.length;
    const err = await labelDeferring(99).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubRateLimited);
    expect((err as GitHubRateLimited).retryAt).toBe(3 * WRITE_GAP_MS);
    expect(calls.length).toBe(made);
  });

  it('the view counts the writes paced and their wait', async () => {
    const { label, limiter } = await setup();
    await Promise.all(range(WRITE_BURST + 2).map((n) => label(n)));
    expect(limiter.view().writes).toEqual({ paced: 2, waitedMs: 3 * WRITE_GAP_MS });
  });
});
