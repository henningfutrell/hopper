// One job repository added or removed (issue #3489, design.md "Job repositories from the CLI"): the account is found, what it
// reaches is checked, and its list is chosen with the repository or without it.
//
// Feature: one job repository added or removed
//   Scenario: the one account that reaches it gets it, written as GitHub writes it; again changes nothing
//   Scenario: several accounts reach it: the one whose login owns it, else a refusal that lists them, until one is named
//   Scenario: a repository made after the last read is found by a new read, also when a read was under way
//   Scenario: one nobody reaches, an unread GitHub, no connected account or an unknown name is refused, and nothing changes
//   Scenario: removed, the account stays connected; removed again, nothing changes
//   Scenario: two adds at once both stay
import { describe, expect, it } from 'vitest';
import { createJobRepositoryEdits } from '../../src/connected-accounts/job-repositories.ts';
import type { ConnectedAccountKey, ConnectedAccountStatus } from '../../src/domain/types.ts';

interface Fake { login: string; github: string[]; seen?: string[]; chosen?: string[]; down?: boolean; ended?: boolean; reading?: Promise<void> }

function setup(accounts: Partial<Record<ConnectedAccountKey, Fake>>) {
  const of = (k: ConnectedAccountKey) => accounts[k]!;
  const reads: ConnectedAccountKey[] = [], chose: [ConnectedAccountKey, string[]][] = [];
  const status = async (): Promise<ConnectedAccountStatus[]> => (Object.keys(accounts) as ConnectedAccountKey[]).map((key) => {
    const a = of(key), base = { provider: 'github', key, via: 'the hopper\'s app' } as const;
    if (a.ended) return { ...base, state: 'expired', account: a.login, connectedAt: 'x', error: 'GitHub refused it' };
    return {
      ...base, state: 'connected', account: a.login, connectedAt: 'x', jobRepositories: a.chosen ?? [],
      ...(a.seen ? { installations: [{ account: a.login, repositorySelection: 'all' as const, repositories: a.seen }] } : {}),
      ...(a.down ? { installationsError: 'GitHub says 503' } : {}), ...(a.reading ? { installationsReading: true as const } : {}),
    };
  });
  const edit = createJobRepositoryEdits({
    status, chosen: (k) => of(k).chosen ?? [],
    read: async (k) => {
      reads.push(k);
      const a = of(k);
      if (a.reading) { await a.reading; delete a.reading; return; } // joined: it began before
      if (!a.down) a.seen = [...a.github];
    },
    choose: async (k, r) => { of(k).chosen = [...r]; chose.push([k, [...r]]); },
  });
  return { edit, reads, chose, accounts };
}
const two = () => setup({
  github: { login: 'ada', github: ['ada/tools', 'acme/shared'], seen: ['ada/tools', 'acme/shared'], chosen: ['ada/old'] },
  'github-2': { login: 'ada-work', github: ['Acme/API', 'acme/shared', 'ada/tools'], seen: ['Acme/API', 'acme/shared', 'ada/tools'] },
});

describe('one job repository added or removed', () => {
  it('adds it to the one account that reaches it, once', async () => {
    const s = two();
    expect(await s.edit({ repository: 'acme/api', enabled: true })).toEqual({ repository: 'Acme/API', enabled: true, changed: true, source: 'github-2', account: 'ada-work', jobRepositories: ['Acme/API'] });
    expect(await s.edit({ repository: 'ACME/api', enabled: true })).toMatchObject({ enabled: true, changed: false, source: 'github-2', jobRepositories: ['Acme/API'] });
    expect(s.chose).toEqual([['github-2', ['Acme/API']]]);
    expect(s.reads).toEqual([]);
  });

  it('takes the owner\'s account when several reach it, else lists them until one is named', async () => {
    const s = two();
    expect(await s.edit({ repository: 'ada/tools', enabled: true })).toMatchObject({ source: 'github', jobRepositories: ['ada/old', 'ada/tools'] });
    const refused = s.edit({ repository: 'acme/shared', enabled: true });
    await expect(refused).rejects.toMatchObject({ status: 409 });
    await expect(refused).rejects.toThrow(/github \(ada\), github-2 \(ada-work\).*--source/);
    expect(s.chose).toHaveLength(1);
    expect(await s.edit({ repository: 'acme/shared', enabled: true, account: 'ADA-work' })).toMatchObject({ source: 'github-2', changed: true });
    await expect(s.edit({ repository: 'acme/shared', enabled: true, account: 'github' })).rejects.toThrow(/job repository of github-2 \(ada-work\) already/);
  });

  it('reads GitHub again for a repository no last read holds, and once more after a read under way', async () => {
    const s = setup({ github: { login: 'ada', github: ['ada/new'], seen: [] } });
    expect(await s.edit({ repository: 'ada/new', enabled: true })).toMatchObject({ changed: true });
    expect(s.reads).toEqual(['github']);
    const joined = setup({ github: { login: 'ada', github: ['ada/new'], seen: [], reading: Promise.resolve() } });
    expect(await joined.edit({ repository: 'ada/new', enabled: true })).toMatchObject({ changed: true });
    expect(joined.reads).toEqual(['github', 'github']);
  });

  it('refuses what it cannot check, and changes nothing', async () => {
    const s = two();
    await expect(s.edit({ repository: 'ada/none', enabled: true })).rejects.toMatchObject({ status: 404 });
    await expect(s.edit({ repository: 'Acme/API', enabled: true, account: 'github' })).rejects.toMatchObject({ status: 404 });
    await expect(s.edit({ repository: 'ada/tools', enabled: true, account: 'nobody' })).rejects.toThrow(/no connected account nobody/);
    expect(s.chose).toEqual([]);
    await expect(setup({ github: { login: 'ada', github: [], down: true } }).edit({ repository: 'ada/x', enabled: true })).rejects.toMatchObject({ status: 503 });
    const ended = setup({ github: { login: 'ada', github: [], ended: true } });
    await expect(ended.edit({ repository: 'ada/x', enabled: true })).rejects.toThrow(/no GitHub account is connected/);
    await expect(ended.edit({ repository: 'ada/x', enabled: true, account: 'ada' })).rejects.toThrow(/not connected \(expired\)/);
  });

  it('removes it, once, from the account it is one of', async () => {
    const s = two();
    await expect(s.edit({ repository: 'ada/old', enabled: false, account: 'github-2' })).rejects.toThrow(/job repository of github \(ada\), not of github-2/);
    expect(await s.edit({ repository: 'ADA/old', enabled: false })).toMatchObject({ enabled: false, changed: true, source: 'github', jobRepositories: [] });
    expect(await s.edit({ repository: 'ada/old', enabled: false })).toEqual({ repository: 'ada/old', enabled: false, changed: false });
    expect(s.chose).toEqual([['github', []]]);
  });

  it('keeps both of two adds at once', async () => {
    const s = setup({ github: { login: 'ada', github: ['ada/a', 'ada/b'] } });
    await Promise.all(['ada/a', 'ada/b'].map((repository) => s.edit({ repository, enabled: true })));
    expect([...s.accounts.github!.chosen!].sort()).toEqual(['ada/a', 'ada/b']);
  });
});
