// Whether a git remote is one the user has enabled (issue #3490): a job repository on GitHub, or a project picked on their GitLab.
import { describe, expect, it } from 'vitest';
import { isJobRemote, remoteName } from '../../src/domain/job-repositories.ts';

type Store = Parameters<typeof isJobRemote>[0];
const store = (github: string[], gitlab?: { baseUrl: string; projects: string[] }): Store => ({
  connectedAccounts: { keys: () => ['github'] }, settings: { getJobRepositories: () => github, getGitLabAccount: () => gitlab },
}) as unknown as Store;

describe('remoteName', () => {
  it.each([
    ['https://github.com/Acme/Widget.git', 'github.com/acme/widget'],
    ['git@github.com:acme/widget.git', 'github.com/acme/widget'],
    ['ssh://git@ssh.github.com:443/acme/widget', 'github.com/acme/widget'],
    ['https://user:secret@gitlab.example:8443/group/sub/widget/', 'gitlab.example/group/sub/widget'],
    ['https://evil.example/x@github.com/acme/widget', 'evil.example/x@github.com/acme/widget'],
  ])('%s is %s', (url, name) => { expect(remoteName(url)).toBe(name); });

  it('a path is no remote', () => { expect(remoteName('/srv/git/widget.git')).toBeUndefined(); });
});

describe('isJobRemote', () => {
  it('a GitHub job repository, in any case, on github.com only', () => {
    expect(isJobRemote(store(['Acme/Widget']), 'github.com/acme/widget')).toBe(true);
    expect(isJobRemote(store(['Acme/Widget']), 'gitlab.com/acme/widget')).toBe(false);
    expect(isJobRemote(store([]), 'github.com/acme/widget')).toBe(false);
  });

  it('a project picked on the user\'s GitLab, on its host only', () => {
    const s = store([], { baseUrl: 'https://gitlab.example', projects: ['group/widget'] });
    expect(isJobRemote(s, 'gitlab.example/group/widget')).toBe(true);
    expect(isJobRemote(s, 'github.com/group/widget')).toBe(false);
  });
});
