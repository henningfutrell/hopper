// Job repositories from the command line. `hopper repo list|add|remove` (issue #3489, design.md "Job repositories from the
// CLI"): the connected accounts with their job repositories, and one job repository added or removed, by the route Sources
// uses. `hopper repo checks <repo>` (issue #677, design.md "Repositories with no checks") prints that job repository's checks
// and the recommended "Add PR checks" job, as GET /api/repo-checks answers it, read from GitHub now.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';
import type { ConnectedAccountStatus } from './domain/types.ts';

export const REPO_USAGE = `  hopper repo list                                   the connected accounts (source: its key), each with its state and its job repositories
  hopper repo add <owner/repo> [--source <name>]     make it a job repository of the connected account that reaches it; --source names the account, by its key or login
  hopper repo remove <owner/repo> [--source <name>]  it is no job repository any more; the account stays connected
  hopper repo checks <owner/repo>                    the job repository's checks for pull requests, the job that adds them when it has none, and its setup`;

const LINE = 'repo list | add <owner/repo> [--source <name>] | remove <owner/repo> [--source <name>] | checks <owner/repo>';

/** What `repo list` prints of an account: named fields only, never a device code or a detail of its sign-in. */
const accountLine = (a: ConnectedAccountStatus) => ({
  source: a.key, provider: a.provider, ...('account' in a ? { account: a.account } : {}), state: a.state, jobRepositories: a.jobRepositories ?? [],
  ...('error' in a ? { error: a.error } : {}),
});

export function repoCall(args: string[]): Call {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { source: { type: 'string' } } });
  const [verb, repo, ...extra] = positionals, { source } = values;
  if (verb === 'list' && repo === undefined && source === undefined) {
    return { role: 'viewer', path: '/api/connected-accounts', pick: (v) => ({ accounts: (v as { accounts: ConnectedAccountStatus[] }).accounts.map(accountLine) }) };
  }
  if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo) || extra.length > 0) throw usage(LINE);
  if (verb === 'add' || verb === 'remove') {
    if (source !== undefined && !source.trim()) throw usage(LINE);
    return { role: 'admin', path: '/ui/api/connected-accounts', body: async () => ({ action: `${verb}-repository`, provider: 'github', repository: repo, ...(source === undefined ? {} : { account: source }) }) };
  }
  if (verb !== 'checks' || source !== undefined) throw usage(LINE);
  return { role: 'viewer', path: `/api/repo-checks?repo=${encodeURIComponent(repo)}` };
}
