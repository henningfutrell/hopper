// Issue #3164 part 1: a Signal is the durable intake record of a work trigger. The pure parts: the entity links of an item,
// the record a source item makes, its trust tier, and the groups of Signals that share a link (Signal correlation).
import { describe, expect, it } from 'vitest';
import { linksOfUrl, relatedJobsOf, signalGroupsOf, signalOfItem, type IntakeSignal } from '../../src/domain/signals.ts';
import type { JobSourceRef } from '../../src/domain/types.ts';

const room = { waitLabels: ['hopper:wait'], hotLabels: ['hopper:hot', 'hot'] };
const ref = (o: Partial<JobSourceRef> = {}): JobSourceRef => ({
  source: 'github', kind: 'github-account', key: 'https://github.com/Octo/App/issues/7', url: 'https://github.com/Octo/App/issues/7',
  title: 'Fix the login', author: 'octo', repo: 'Octo/App', number: 7, labels: ['hopper'], ...o,
});

describe('the entity links of a URL', () => {
  it('names the repository and the issue, pull request or merge request, lower case', () => {
    expect(linksOfUrl('https://github.com/Octo/App/issues/7')).toEqual([{ kind: 'repo', ref: 'octo/app' }, { kind: 'issue', ref: 'octo/app#7' }]);
    expect(linksOfUrl('https://github.com/octo/app/pull/9')).toEqual([{ kind: 'repo', ref: 'octo/app' }, { kind: 'pull-request', ref: 'octo/app#9' }]);
    expect(linksOfUrl('https://gitlab.example.com/grp/sub/proj/-/issues/3')).toEqual([{ kind: 'repo', ref: 'grp/sub/proj' }, { kind: 'issue', ref: 'grp/sub/proj#3' }]);
    expect(linksOfUrl('https://gitlab.example.com/grp/proj/-/merge_requests/4')).toEqual([{ kind: 'repo', ref: 'grp/proj' }, { kind: 'merge-request', ref: 'grp/proj!4' }]);
  });

  it('names nothing for a URL it does not know, or no URL', () => {
    expect(linksOfUrl('https://example.com/a')).toEqual([]);
    expect(linksOfUrl('not a url')).toEqual([]);
    expect(linksOfUrl(undefined)).toEqual([]);
  });
});

describe('the Signal of a source item', () => {
  it('keeps the item key as its dedupe key, its source, links, summary, provenance and priority', () => {
    const s = signalOfItem(ref({ origin: 'trusted', linkedPulls: [{ url: 'https://github.com/octo/app/pull/9', trusted: true }] }), 60, room);
    expect(s).toEqual({
      key: 'https://github.com/Octo/App/issues/7', sourceType: 'github-account', source: 'github', summary: 'Fix the login',
      url: 'https://github.com/Octo/App/issues/7',
      links: [{ kind: 'repo', ref: 'octo/app' }, { kind: 'issue', ref: 'octo/app#7' }, { kind: 'pull-request', ref: 'octo/app#9' }],
      payload: { labels: ['hopper'] }, provenance: { author: 'octo' }, trust: 'trusted', priority: 60, hot: false, wait: false,
    });
  });

  it('is hot or tagged to wait by the room label names, case blind', () => {
    expect(signalOfItem(ref({ labels: ['hopper', 'HOT'] }), 50, room)).toMatchObject({ hot: true, wait: false });
    expect(signalOfItem(ref({ labels: ['hopper:wait', 'hopper:hot'] }), 50, room)).toMatchObject({ hot: true, wait: true });
  });

  it('a source that judges origins and gave none is pending; one that does not judge them is unjudged', () => {
    expect(signalOfItem(ref(), 50, room).trust).toBe('pending');
    expect(signalOfItem(ref({ origin: 'approved' }), 50, room).trust).toBe('approved');
    expect(signalOfItem(ref({ kind: 'gitlab-account', source: 'gitlab' }), 50, room).trust).toBe('unjudged');
    expect(signalOfItem(ref({ kind: 'manual' }), 50, room).trust).toBe('unjudged');
  });

  it('keeps its assignee and the repository the source named, when the URL names none', () => {
    const s = signalOfItem(ref({ url: 'https://example.com/thread/1', key: 'thread-1', assignee: 'octo', repo: 'octo/app', number: undefined }), 50, room);
    expect(s.links).toEqual([{ kind: 'repo', ref: 'octo/app' }]);
    expect(s.payload).toEqual({ labels: ['hopper'], assignee: 'octo' });
  });
});

describe('Signal correlation', () => {
  const sig = (id: string, links: IntakeSignal['links']): IntakeSignal => ({
    id, key: id, sourceType: 'manual', source: 'm', summary: id, links, payload: {}, provenance: { author: 'a' }, trust: 'unjudged',
    priority: 50, hot: false, wait: false, receivedAt: '2026-12-03T00:00:00.000Z', jobIds: [],
  });

  it('groups Signals that share an entity link other than a repository, through chains, in the order given', () => {
    const groups = signalGroupsOf([
      sig('a', [{ kind: 'repo', ref: 'octo/app' }, { kind: 'issue', ref: 'octo/app#1' }]),
      sig('b', [{ kind: 'repo', ref: 'octo/app' }, { kind: 'issue', ref: 'octo/app#2' }]),
      sig('c', [{ kind: 'issue', ref: 'octo/app#1' }, { kind: 'incident', ref: 'inc-9' }]),
      sig('d', [{ kind: 'incident', ref: 'inc-9' }]),
    ]);
    expect(groups).toEqual([{ link: { kind: 'issue', ref: 'octo/app#1' }, signalIds: ['a', 'c', 'd'] }]);
  });

  it('a Signal alone is in no group', () => {
    expect(signalGroupsOf([sig('a', [{ kind: 'issue', ref: 'x#1' }])])).toEqual([]);
  });

  // Part 2: the watcher reads the groups as the jobs they made, so it can join related work into one.
  it('names the jobs of each group among the jobs asked, a group of one such job left out', () => {
    const withJobs = (id: string, links: IntakeSignal['links'], jobIds: string[]): IntakeSignal => ({ ...sig(id, links), jobIds });
    const signals = [
      withJobs('a', [{ kind: 'pull-request', ref: 'octo/app#9' }], ['j0', 'j1']),
      withJobs('b', [{ kind: 'pull-request', ref: 'octo/app#9' }, { kind: 'thread', ref: 'c1/t1' }], ['j2']),
      withJobs('c', [{ kind: 'thread', ref: 'c1/t1' }], ['j3']),
      withJobs('d', [{ kind: 'incident', ref: 'inc-1' }], ['j4']),
      withJobs('e', [{ kind: 'incident', ref: 'inc-1' }], ['j5']),
    ];
    expect(relatedJobsOf(signals, ['j3', 'j1', 'j2', 'j4'])).toEqual([{ link: { kind: 'pull-request', ref: 'octo/app#9' }, jobIds: ['j3', 'j1', 'j2'] }]);
    expect(relatedJobsOf(signals, [])).toEqual([]);
  });
});
