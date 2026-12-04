// What the fake GitLab answers for the wake-on-change monitors (issue #3175 part 10): a branch's tip, the statuses of a commit
// (each pipeline job's), and a project's deployments to an environment, newest first.

/** A branch: its tip `sha` and the statuses of that commit (`allowFailure`: a job allowed to fail). */
export interface FakeGitLabBranch { project: string; name: string; sha: string; statuses: { name: string; status: string; allowFailure?: boolean }[] }
/** A deployment to an environment, by its id; its status as GitLab names it (`created`, `running`, `success`, …). */
export interface FakeGitLabDeployment { project: string; environment: string; id: number; sha: string; status: string }

type Send = (status: number, body: unknown) => void;

/** Answers a monitor's read of `url` for `projects`; false: not one. */
export function monitorFacts(fake: { branches: FakeGitLabBranch[]; deployments: FakeGitLabDeployment[] }, url: URL, projects: string[], send: Send): boolean {
  const at = /^\/api\/v4\/projects\/([^/]+)\/(repository\/branches\/(.+)|repository\/commits\/([^/]+)\/statuses|deployments)$/.exec(url.pathname);
  if (!at) return false;
  const project = decodeURIComponent(at[1]!);
  if (!projects.includes(project)) { send(404, { message: '404 Project Not Found' }); return true; }
  if (at[3] !== undefined) {
    const found = fake.branches.find((b) => b.project === project && b.name === decodeURIComponent(at[3]!));
    if (found) send(200, { name: found.name, commit: { id: found.sha } }); else send(404, { message: '404 Branch Not Found' });
  } else if (at[4] !== undefined) {
    const sha = decodeURIComponent(at[4]);
    const found = fake.branches.find((b) => b.project === project && b.sha === sha);
    send(200, (found?.statuses ?? []).map((s, i) => ({ id: i + 1, sha, name: s.name, status: s.status, allow_failure: s.allowFailure ?? false })));
  } else {
    const env = url.searchParams.get('environment');
    const list = fake.deployments.filter((d) => d.project === project && (!env || d.environment === env)).sort((a, b) => b.id - a.id);
    send(200, list.slice(0, Number(url.searchParams.get('per_page') ?? 20)).map((d) => ({ id: d.id, sha: d.sha, status: d.status, environment: { name: d.environment } })));
  }
  return true;
}
