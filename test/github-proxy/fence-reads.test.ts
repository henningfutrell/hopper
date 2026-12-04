// Issue #3176 parts 5 and 6: the broker hands an `issue.comments`, `issue.view`, `pr.view` or `pr.reviews` answer to the
// user's read fence, read from GitHub or from the repo-query cache, with the operation, the repository read and the
// account that acts; no other operation goes through it.
import { describe, expect, it } from 'vitest';
import { mintLinkKey } from '../../src/client/link.ts';
import type { Job } from '../../src/domain/types.ts';
import { createGitHubProxy, holdsProxyToken, proxyToken, type ProxyApi, type ProxyRequest, type ProxyUser } from '../../src/github-proxy/index.ts';

function broker(fence?: ProxyUser['fenceRead']) {
  const key = mintLinkKey().privateKey;
  const job = { id: 'job-1', status: 'running', laneId: 'm/lane-1', source: { source: 's', kind: 'github', key: 'x', repo: 'octo/tools', number: 7 } } as Job;
  const user: ProxyUser = { id: 'u1', holds: (p) => holdsProxyToken(key, p), job: () => job, machineOf: () => 'm', record: () => {}, ...(fence ? { fenceRead: fence } : {}) };
  const asked: string[] = [];
  const api: ProxyApi = {
    perform: async (r) => {
      asked.push(r.op);
      if (r.op === 'issue.comments') return { number: 7, url: 'https://github.com/octo/tools/issues/7', comments: [{ id: 1, author: 'stranger', body: 'raw text', url: 'c1' }] };
      if (r.op === 'pr.commits') return { number: 7, url: 'https://github.com/octo/tools/pull/7', commits: [{ sha: 'a', message: 'raw commit', author: 'stranger' }] };
      return { number: 7, url: 'https://github.com/octo/tools/issues/7', body: 'raw body' };
    },
    repo: async () => { throw new Error('not read'); }, head: async () => { throw new Error('not read'); }, pullRequestBase: async () => { throw new Error('not read'); },
  };
  const proxy = createGitHubProxy({
    user: () => user, limiter: { take: () => undefined }, log: () => {}, now: () => 0,
    connection: () => ({ jobRepositories: () => ['octo/tools'], contribution: () => false, login: () => 'owner', api: () => api }),
  });
  const bearer = `Bearer ${proxyToken(key, 'u1', 'job-1')}`;
  return { asked, ask: (req: ProxyRequest) => proxy.handle(bearer, req) };
}

describe('the broker fences the text a job reads (issue #3176 parts 5 and 6)', () => {
  it('fences a read from GitHub and from the cache, with the operation, the repository read and the acting account', async () => {
    const calls: [string, string, string | undefined][] = [];
    const b = broker(async (job, op, repo, result, login) => {
      calls.push([op, repo, login]);
      expect(job.id).toBe('job-1');
      return { ...result, comments: (result.comments as object[]).map((c) => ({ ...c, body: 'summary', fenced: true })) };
    });
    const first = await b.ask({ op: 'issue.comments', repo: 'octo/tools', number: 7 });
    expect(first).toMatchObject({ status: 200, body: { source: 'github', comments: [{ body: 'summary', fenced: true }] } });
    const kept = await b.ask({ op: 'issue.comments', repo: 'octo/tools', number: 7 });
    expect(kept).toMatchObject({ status: 200, body: { source: 'cache', comments: [{ body: 'summary', fenced: true }] } });
    expect(b.asked).toEqual(['issue.comments']);
    expect(calls).toEqual([['issue.comments', 'octo/tools', 'owner'], ['issue.comments', 'octo/tools', 'owner']]);
    // The fence ran on an answer only: the cache keeps GitHub's.
    expect(JSON.stringify(first.body)).not.toContain('raw text');
  });

  it('fences an issue\'s and a pull request\'s body, and the reviews', async () => {
    const ops: string[] = [];
    const b = broker(async (_j, op, _r, result) => { ops.push(op); return { ...result, body: 'summary', fenced: true }; });
    for (const op of ['issue.view', 'pr.view', 'pr.reviews'] as const) {
      expect(await b.ask({ op, repo: 'octo/tools', number: 7 })).toMatchObject({ status: 200, body: { body: 'summary', fenced: true } });
    }
    expect(ops).toEqual(['issue.view', 'pr.view', 'pr.reviews']);
  });

  it('no other read goes through the fence; with no fence the text is as read', async () => {
    const calls: string[] = [];
    const b = broker(async (_j, op, _r, result) => { calls.push(op); return result; });
    expect(await b.ask({ op: 'pr.commits', repo: 'octo/tools', number: 7 })).toMatchObject({ status: 200, body: { commits: [{ message: 'raw commit' }] } });
    expect(calls).toEqual([]);
    const plain = broker();
    expect(await plain.ask({ op: 'issue.comments', repo: 'octo/tools', number: 7 })).toMatchObject({ status: 200, body: { comments: [{ body: 'raw text' }] } });
    expect(await plain.ask({ op: 'issue.view', repo: 'octo/tools', number: 7 })).toMatchObject({ status: 200, body: { body: 'raw body' } });
  });
});
