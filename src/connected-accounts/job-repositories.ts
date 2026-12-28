// One job repository added or removed (issue #3489, design.md "Job repositories from the CLI"): `hopper repo add|remove`.
// Sources sends the whole list (`choose`); a script names one repository, so the hopper finds its connected account, checks
// that the account reaches it, and chooses the account's list with it or without it — the same `choose`, so its source syncs
// at once. Done here, not in the CLI: the list is read and written with nothing between, so two adds at once both stay.
import type { ConnectedAccountKey, ConnectedAccountStatus, JobRepositoryChange, JobRepositoryEdit } from '../domain/types.ts';

/** Why a job repository was not added or removed; `status`: what the route answers. Nothing was changed. */
export class JobRepositoryRefused extends Error {
  readonly status: 404 | 409 | 503;
  constructor(status: 404 | 409 | 503, message: string) { super(message); this.status = status; }
}

type Connected = Extract<ConnectedAccountStatus, { state: 'connected' }>;

export interface JobRepositoryEditsOptions {
  /** Every connected account's status, the first's first. */
  status(): Promise<ConnectedAccountStatus[]>;
  /** Reads what the account reaches from GitHub now, or joins the read under way. */
  read(key: ConnectedAccountKey): Promise<void>;
  /** The account's job repositories now, also while it is not connected. */
  chosen(key: ConnectedAccountKey): string[];
  choose(key: ConnectedAccountKey, repositories: readonly string[]): Promise<unknown>;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const isConnected = (a: ConnectedAccountStatus): a is Connected => a.state === 'connected';
const loginOf = (a: ConnectedAccountStatus): string | undefined => ('account' in a ? a.account : undefined);
const named = (a: ConnectedAccountStatus): string => { const login = loginOf(a); return login ? `${a.key} (${login})` : a.key; };
const list = (accounts: readonly ConnectedAccountStatus[]): string => accounts.map(named).join(', ');
/** The repository as GitHub writes it, when the account reached it at its last read. */
const reached = (a: Connected, repository: string): string | undefined => a.installations?.flatMap((i) => i.repositories).find((r) => same(r, repository));

export function createJobRepositoryEdits(o: JobRepositoryEditsOptions) {
  const holds = (key: ConnectedAccountKey, repository: string): boolean => o.chosen(key).some((r) => same(r, repository));

  /** The account `name` is: its key, else its login. */
  const find = (accounts: readonly ConnectedAccountStatus[], name: string): ConnectedAccountStatus => {
    const found = accounts.find((a) => a.key === name) ?? accounts.find((a) => { const login = loginOf(a); return login !== undefined && same(login, name); });
    if (!found) throw new JobRepositoryRefused(404, `no connected account ${name}: the connected accounts are ${list(accounts)}`);
    return found;
  };

  const answer = (repository: string, enabled: boolean, changed: boolean, a?: ConnectedAccountStatus): JobRepositoryChange => {
    const login = a && loginOf(a);
    return { repository, enabled, changed, ...(a ? { source: a.key, ...(login ? { account: login } : {}), jobRepositories: o.chosen(a.key) } : {}) };
  };

  /** The accounts with what they reach now: GitHub is read for them only when no last read holds the repository. */
  async function reaching(keys: readonly ConnectedAccountKey[], repository: string): Promise<{ all: Connected[]; reach: Connected[] }> {
    const look = async () => { const all = (await o.status()).filter(isConnected).filter((a) => keys.includes(a.key)); return { all, reach: all.filter((a) => reached(a, repository)) }; };
    let now = await look();
    if (now.reach.length > 0) return now;
    // A read under way may have begun before the repository was there: once it ended, one more is read.
    const underWay = now.all.filter((a) => a.installationsReading).map((a) => a.key);
    await Promise.all(keys.map((k) => o.read(k)));
    now = await look();
    if (now.reach.length > 0 || underWay.length === 0) return now;
    await Promise.all(underWay.map((k) => o.read(k)));
    return look();
  }

  /** The one account of those that reach the repository: the only one, or the one whose login owns it. */
  function pick(repository: string, all: readonly Connected[], reach: readonly Connected[]): Connected {
    if (reach.length === 0) {
      const unread = all.filter((a) => a.installationsError);
      if (unread.length > 0) throw new JobRepositoryRefused(503, `${repository} could not be checked: ${unread.map((a) => `${named(a)}: ${a.installationsError}`).join('; ')}`);
      throw new JobRepositoryRefused(404, `${repository} is not there, or not reached by ${list(all)}: check its name, and that the hopper's app is installed on it or the account's token reaches it`);
    }
    const owner = repository.slice(0, repository.indexOf('/'));
    const one = reach.length === 1 ? reach[0] : reach.find((a) => same(a.account, owner));
    if (!one) throw new JobRepositoryRefused(409, `more than one connected account reaches ${repository}: ${list(reach)}. Name one: hopper repo add ${repository} --source <${reach.map((a) => a.key).join('|')}>`);
    return one;
  }

  async function add(repository: string, account: string | undefined): Promise<JobRepositoryChange> {
    const accounts = await o.status();
    const wanted = account === undefined ? undefined : find(accounts, account);
    const holder = accounts.find((a) => holds(a.key, repository));
    if (holder && (!wanted || wanted.key === holder.key)) return answer(repository, true, false, holder);
    if (holder) throw new JobRepositoryRefused(409, `${repository} is a job repository of ${named(holder)} already, and of one account only: remove it there first`);
    if (wanted && !isConnected(wanted)) throw new JobRepositoryRefused(409, `${named(wanted)} is not connected (${wanted.state}): connect it in Sources first`);
    const candidates = (wanted ? [wanted] : accounts).filter(isConnected).map((a) => a.key);
    if (candidates.length === 0) throw new JobRepositoryRefused(409, 'no GitHub account is connected: connect one in Sources first');
    const { all, reach } = await reaching(candidates, repository);
    // The read may have added it: the new-repository policy `accept` (issue #2795).
    const accepted = all.find((a) => holds(a.key, repository));
    if (accepted) return answer(reached(accepted, repository) ?? repository, true, true, accepted);
    const one = pick(repository, all, reach), name = reached(one, repository)!;
    await o.choose(one.key, [...o.chosen(one.key), name]);
    return answer(name, true, true, one);
  }

  async function remove(repository: string, account: string | undefined): Promise<JobRepositoryChange> {
    const accounts = await o.status();
    const wanted = account === undefined ? undefined : find(accounts, account);
    const holder = accounts.find((a) => holds(a.key, repository));
    if (!holder) return answer(repository, false, false, wanted);
    if (wanted && wanted.key !== holder.key) throw new JobRepositoryRefused(409, `${repository} is a job repository of ${named(holder)}, not of ${named(wanted)}`);
    await o.choose(holder.key, o.chosen(holder.key).filter((r) => !same(r, repository)));
    return answer(repository, false, true, holder);
  }

  return (edit: JobRepositoryEdit): Promise<JobRepositoryChange> => (edit.enabled ? add : remove)(edit.repository, edit.account);
}
