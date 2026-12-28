// Every job repository of a user (issue #1448): the job repositories of each of their connected accounts — the first, and
// each further one —, in account order, each once. A repository is a job repository of one account at most.
import { CONNECTED_ACCOUNT_PROVIDERS, type ConnectedAccountKey } from './connected-accounts.ts';
import type { UserStore } from './store.ts';

type Accounts = Pick<UserStore, 'connectedAccounts' | 'settings'>;

export function everyJobRepository(store: Accounts): string[] {
  const keys: ConnectedAccountKey[] = [...CONNECTED_ACCOUNT_PROVIDERS, ...store.connectedAccounts.keys().filter((k) => !(CONNECTED_ACCOUNT_PROVIDERS as readonly string[]).includes(k))];
  return [...new Set(keys.flatMap((k) => store.settings.getJobRepositories(k)))];
}

/**
 * A git remote as one name, `<host>/<path>` in lower case, whatever form its URL has (issue #3490): no scheme, sign-in, port
 * or `.git`; `ssh.github.com` is `github.com`. Undefined: not a URL of a repository on a host.
 */
export function remoteName(url: string): string | undefined {
  const m = /^([^/:]+)(?::\d+(?=\/))?[:/]\/*(.+?)\/*$/.exec(url.replace(/^[a-z+]+:\/\//i, '').replace(/^[^/]*@/, '').toLowerCase());
  return m ? `${m[1] === 'ssh.github.com' ? 'github.com' : m[1]!}/${m[2]!.replace(/\.git$/, '')}` : undefined;
}

/** Whether `remote` (a `remoteName`) is one of the user's job repositories on GitHub, or a project picked on their GitLab (issue #3490). */
export function isJobRemote(store: Accounts, remote: string): boolean {
  const gitlab = store.settings.getGitLabAccount();
  return everyJobRepository(store).some((r) => remoteName(`https://github.com/${r}`) === remote)
    || (gitlab?.projects ?? []).some((p) => remoteName(`${gitlab!.baseUrl}/${p}`) === remote);
}
