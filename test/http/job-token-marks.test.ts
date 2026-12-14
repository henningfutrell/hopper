// The key history of a job's proxy token (issue #3407 part 3), at the seam: where a `/job/*` request carries the token, and
// that only a token the hopper made for one of the user's jobs is marked — a forged one names no key.
import { describe, expect, it } from 'vitest';
import { proxyToken } from '../../src/github-proxy/token.ts';
import { jobProxyTokenIn, jobTokenMarkOf } from '../../src/http/job-token-marks.ts';
import type { Tenants } from '../../src/http/tenants.ts';

const TOKEN = proxyToken('link key', 'u1', 'job-1');
const basic = (password: string) => `Basic ${Buffer.from(`x-access-token:${password}`).toString('base64')}`;

describe('a job\'s proxy token on /job/* (issue #3407 part 3)', () => {
  it('is read as a Bearer token, as git\'s password, or from x-hopper-job-token', () => {
    expect(jobProxyTokenIn({ authorization: `Bearer ${TOKEN}` })).toBe(TOKEN);
    expect(jobProxyTokenIn({ authorization: basic(TOKEN) })).toBe(TOKEN);
    expect(jobProxyTokenIn({ 'x-hopper-job-token': TOKEN })).toBe(TOKEN);
    expect(jobProxyTokenIn({})).toBeUndefined();
    expect(jobProxyTokenIn({ authorization: basic('') })).toBeUndefined();
  });

  it('marks only a token the hopper made, under the job\'s user, named by its job', () => {
    const tenants = { user: (id: string) => (id === 'u1' ? { githubProxy: { user: { made: (p: { jobId: string; mac: string }) => p.jobId === 'job-1' && TOKEN.endsWith(p.mac) } } } : undefined) } as unknown as Pick<Tenants, 'user'>;
    expect(jobTokenMarkOf(tenants, { authorization: `Bearer ${TOKEN}` })).toEqual({ tokenId: 'jp-job-1', userId: 'u1', label: 'job job-1' });
    expect(jobTokenMarkOf(tenants, { authorization: `Bearer ${proxyToken('another key', 'u1', 'job-1')}` })).toBeUndefined();
    expect(jobTokenMarkOf(tenants, { authorization: `Bearer ${proxyToken('link key', 'u2', 'job-1')}` })).toBeUndefined();
    expect(jobTokenMarkOf(tenants, { authorization: 'Bearer not-a-token' })).toBeUndefined();
  });
});
