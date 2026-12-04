// The newest deployment to an environment over REST (issue #3175 part 4), read by the connected account's adapter for a
// wake-on-change monitor: the newest deployment (`GET /repos/{owner}/{repo}/deployments?environment=`, one; Deployments: read)
// and the state of its newest status (`GET /repos/{owner}/{repo}/deployments/{id}/statuses`, one). GitHub lists both newest first.
import type { LatestDeployment } from '../api.ts';
import { splitRepo } from './http.ts';
import type { Request } from './http.ts';

interface Deployment { id?: number; sha?: string }
interface DeploymentStatus { state?: string }

/** The newest deployment to `environment` of `repo`, and the state of its newest status; undefined: none. Any error throws. */
export async function latestDeployment(req: Request, token: string, repo: string, environment: string): Promise<LatestDeployment | undefined> {
  const at = { ...splitRepo(repo), headers: { authorization: `token ${token}` } };
  const deployments = (await req('GET /repos/{owner}/{repo}/deployments', { ...at, environment, per_page: 1 })).data as Deployment[];
  const newest = deployments[0];
  if (newest?.id === undefined) return undefined;
  const statuses = (await req('GET /repos/{owner}/{repo}/deployments/{deployment_id}/statuses', { ...at, deployment_id: newest.id, per_page: 1 })).data as DeploymentStatus[];
  const status = statuses[0]?.state;
  return { id: newest.id, sha: newest.sha ?? '', ...(status ? { status } : {}) };
}
