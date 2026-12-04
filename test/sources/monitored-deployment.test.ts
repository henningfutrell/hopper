// Issue #3175 part 4: the deployments a wake-on-change monitor reads. Over REST the newest deployment to the environment
// (`GET /repos/{owner}/{repo}/deployments`, one) and the state of its newest status (`.../deployments/{id}/statuses`, one);
// the GitHub source makes of it what the monitor reads. A repository GitHub does not know is `not_found`.
import { describe, expect, it } from 'vitest';
import { GitHubApiError } from '../../src/sources/github/api.ts';
import type { Request } from '../../src/sources/github/http/http.ts';
import { latestDeployment } from '../../src/sources/github/http/rest-deployments.ts';
import { monitoredDeployment } from '../../src/sources/github/watched.ts';

const URL = 'https://github.com/octo/tools/deployments/production';

function fakeRequest(deployments: unknown[], statuses: unknown[]) {
  const asked: { route: string; params: Record<string, unknown> }[] = [];
  const req = (async (route: string, params: Record<string, unknown>) => {
    asked.push({ route, params: { ...params, headers: undefined } });
    return { data: route.endsWith('/statuses') ? statuses : deployments };
  }) as unknown as Request;
  return { req, asked };
}

describe('the newest deployment to an environment, over REST (latestDeployment, issue #3175 part 4)', () => {
  it('the newest deployment and the state of its newest status', async () => {
    const { req, asked } = fakeRequest([{ id: 42, sha: 'c'.repeat(40), ref: 'main', environment: 'production' }], [{ state: 'in_progress' }]);
    expect(await latestDeployment(req, 't', 'octo/tools', 'production')).toEqual({ id: 42, sha: 'c'.repeat(40), status: 'in_progress' });
    expect(asked).toEqual([
      { route: 'GET /repos/{owner}/{repo}/deployments', params: { owner: 'octo', repo: 'tools', environment: 'production', per_page: 1, headers: undefined } },
      { route: 'GET /repos/{owner}/{repo}/deployments/{deployment_id}/statuses', params: { owner: 'octo', repo: 'tools', deployment_id: 42, per_page: 1, headers: undefined } },
    ]);
  });

  it('a deployment with no status yet: no status; an environment with no deployment: none', async () => {
    expect(await latestDeployment(fakeRequest([{ id: 42, sha: 'c'.repeat(40) }], []).req, 't', 'octo/tools', 'production')).toEqual({ id: 42, sha: 'c'.repeat(40) });
    expect(await latestDeployment(fakeRequest([], []).req, 't', 'octo/tools', 'production')).toBeUndefined();
  });
});

describe('the deployments a wake-on-change monitor reads (monitoredDeployment, issue #3175 part 4)', () => {
  it('the newest deployment to the environment, or none', async () => {
    const deployment = { id: 42, sha: 'c'.repeat(40), status: 'success' };
    expect(await monitoredDeployment({ latestDeployment: async () => deployment }, 'octo/tools', 'production')).toEqual({ url: URL, state: 'found', deployment });
    expect(await monitoredDeployment({ latestDeployment: async () => undefined }, 'octo/tools', 'production')).toEqual({ url: URL, state: 'found' });
  });

  it('a repository GitHub does not know: not_found; a connection that reads no deployment throws; so does another error', async () => {
    expect(await monitoredDeployment({ latestDeployment: async () => { throw new GitHubApiError('Not Found', true, 404); } }, 'octo/gone', 'production'))
      .toEqual({ url: 'https://github.com/octo/gone/deployments/production', state: 'not_found' });
    await expect(monitoredDeployment({}, 'octo/tools', 'production')).rejects.toThrow('reads no deployment');
    await expect(monitoredDeployment({ latestDeployment: async () => { throw new GitHubApiError('rate limited', false, 429); } }, 'octo/tools', 'production')).rejects.toThrow('rate limited');
  });
});
