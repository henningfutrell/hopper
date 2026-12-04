// Issue #1245: a job's own wait always names what it waits on, typed — a pull request, a job, an item, a person's
// question, an approval, a grant, its own command, or an outside event. A job never enters `waiting_on` without it. Pure.
import { describe, expect, it } from 'vitest';
import { settledAlready, settledBy, waitedPullRequests, waitEntryProblem, waitOnLabel, waitOnOf, waitsFor, type WaitOn } from '../../src/domain/wait-on.ts';
import type { Job } from '../../src/domain/types.ts';

const since = '2026-10-15T00:00:00.000Z';

describe('what a wait waits on (issue #1245)', () => {
  it.each<[string, WaitOn]>([
    ['pr 12 merge', { kind: 'pull_request', number: 12, about: 'merge' }],
    ['PR #12 checks', { kind: 'pull_request', number: 12, about: 'checks' }],
    ['pull request 7 review', { kind: 'pull_request', number: 7, about: 'review' }],
    // Issue #3175: a wake-on-change monitor on the pull request.
    ['pr 12 change', { kind: 'pull_request', number: 12, about: 'change' }],
    ['o/r#9 any change', { kind: 'pull_request', repo: 'o/r', number: 9, about: 'change' }],
    ['o/r#9 merge', { kind: 'pull_request', repo: 'o/r', number: 9, about: 'merge' }],
    // Issue #1731: a pull request in another repository than the job's own.
    ['pr Some-Org/infra.code#79 checks', { kind: 'pull_request', repo: 'Some-Org/infra.code', number: 79, about: 'checks' }],
    ['job 1a2b3c', { kind: 'job', jobId: '1a2b3c' }],
    ['issue #45', { kind: 'item', number: 45 }],
    // Issue #3175 part 2: a wake-on-change monitor on the issue.
    ['issue 45 change', { kind: 'item', number: 45, about: 'change' }],
    ['issue o/r#45 any change', { kind: 'item', repo: 'o/r', number: 45, about: 'change' }],
    ['question q-7', { kind: 'question', questionId: 'q-7' }],
    ['sandbox approval', { kind: 'approval', of: 'sandbox' }],
    ['template approval', { kind: 'approval', of: 'template' }],
    ['vault grant', { kind: 'grant' }],
    ['own command', { kind: 'own_command' }],
    ['outside: the release of v2', { kind: 'outside', what: 'the release of v2' }],
    ['outside: gated: the gitops apply of platform#12', { kind: 'outside', what: 'the gitops apply of platform#12', why: 'gated' }],
    ['outside: not managed: a fix in else/where#4', { kind: 'outside', what: 'a fix in else/where#4', why: 'not_managed' }],
    ['outside: Not managed - a fix upstream', { kind: 'outside', what: 'a fix upstream', why: 'not_managed' }],
  ])('on: "%s"', (on, want) => {
    expect(waitOnOf({ for: 'something', on })).toEqual(want);
  });

  it('with no on: line, it is read from what the job wrote', () => {
    expect(waitOnOf({ for: 'PR #31 to merge' })).toEqual({ kind: 'pull_request', number: 31, about: 'merge' });
    expect(waitOnOf({ for: 'the checks of pull request 31' })).toEqual({ kind: 'pull_request', number: 31, about: 'checks' });
    expect(waitOnOf({ for: 'a fix for the changes asked on PR 31' })).toEqual({ kind: 'pull_request', number: 31, about: 'merge' });
    expect(waitOnOf({ for: 'the tests', until: 'background command b7x2 ends' })).toEqual({ kind: 'own_command' });
    expect(waitOnOf({ for: 'the sandbox template to be approved' })).toEqual({ kind: 'approval', of: 'template' });
    expect(waitOnOf({ for: 'a vault grant for the token' })).toEqual({ kind: 'grant' });
    expect(waitOnOf({ for: 'write access to the repository' })).toEqual({ kind: 'outside', what: 'write access to the repository' });
  });

  it('a number with no owner is in the repository the text names, never the job\'s own (issue #2090)', () => {
    const elsewhere = { kind: 'pull_request', repo: 'Some-Org/infra-code', number: 95, about: 'merge' };
    expect(waitOnOf({ for: 'the trunk merge of PR #95 in Some-Org/infra-code' })).toEqual(elsewhere);
    expect(waitOnOf({ for: 'a merge', on: 'pr 95 merge in repository `Some-Org/infra-code`' })).toEqual(elsewhere);
    expect(waitOnOf({ for: 'PR #95 to merge', until: 'a poll of https://github.com/Some-Org/infra-code/pull/95' })).toEqual(elsewhere);
    // The repository written after the number is the one it is in.
    expect(waitOnOf({ for: 'a fix in a/b, then PR #95 in Some-Org/infra-code to merge' })).toEqual(elsewhere);
    expect(waitOnOf({ for: 'a merge', on: 'issue 4 in x/y' })).toEqual({ kind: 'item', repo: 'x/y', number: 4 });
    // A path is no repository.
    expect(waitOnOf({ for: 'PR #95 to merge', until: 'scripts/poll.sh ends' })).toEqual({ kind: 'pull_request', number: 95, about: 'merge' });
  });

  it('a wait on another repository\'s pull request is not ended by the job\'s own with the same number (issue #2090)', () => {
    const job = (wait: Parameters<typeof waitOnOf>[0]): Job =>
      ({ id: 'j', status: 'waiting_on', wait: { ...wait, since, on: waitOnOf(wait) }, source: { repo: 'o/platform' } }) as unknown as Job;
    const named = job({ for: 'the trunk merge of PR #95 in Some-Org/infra-code', until: 'a background poll of its state' });
    const outside = job({ for: 'the trunk merge', on: 'outside: gated: trunk merge of PR #95 in Some-Org/infra-code' });
    const own = settledBy({ type: 'job.waited_pull_request_ended', data: { pullRequest: 'https://github.com/o/platform/pull/95', state: 'merged' } })!;
    const theirs = settledBy({ type: 'job.waited_pull_request_ended', data: { pullRequest: 'https://github.com/Some-Org/infra-code/pull/95', state: 'merged' } })!;
    expect([waitsFor(named, own), waitsFor(outside, own)]).toEqual([false, false]);
    expect(waitsFor(named, theirs)).toBe(true);
    expect(waitedPullRequests([named, outside])).toEqual([{ repo: 'Some-Org/infra-code', number: 95, jobIds: ['j'] }]);
    const ledger = { get: () => undefined, byPullRequest: (url: string) => (url.includes('/o/platform/') ? { pullRequestState: 'merged' as const } : undefined) };
    expect(settledAlready(named.wait!.on!, 'o/platform', ledger)).toBeUndefined();
  });

  it('an on: line it cannot read is an outside event with what the job wrote', () => {
    expect(waitOnOf({ for: 'a release', on: 'the moon' })).toEqual({ kind: 'outside', what: 'the moon' });
  });

  it('is said in a few words', () => {
    expect(waitOnLabel({ kind: 'pull_request', number: 12, about: 'merge' })).toBe('PR #12 to merge');
    expect(waitOnLabel({ kind: 'pull_request', repo: 'o/r', number: 12, about: 'checks' })).toBe('o/r#12 checks to end');
    expect(waitOnLabel({ kind: 'pull_request', number: 12, about: 'change' })).toBe('PR #12 to change');
    expect(waitOnLabel({ kind: 'item', number: 12, about: 'change' })).toBe('issue #12 to change');
  });

  it('an outside wait says why a person acts (issue #1510): the repository is not managed, or the step is gated; else it is flagged', () => {
    expect(waitOnLabel({ kind: 'outside', what: 'a fix upstream', why: 'not_managed' })).toBe('outside (not managed): a fix upstream');
    expect(waitOnLabel({ kind: 'outside', what: 'the IaC apply', why: 'gated' })).toBe('outside (gated): the IaC apply');
    expect(waitOnLabel({ kind: 'outside', what: 'a release' })).toBe('outside (reason not given): a release');
  });
});

describe('a job enters waiting_on only with what it waits on (issue #1245)', () => {
  const job = (over: Partial<Job>): Job => ({ id: 'j1', status: 'running', ...over }) as Job;
  it('without a dependency it is refused', () => {
    expect(waitEntryProblem(job({}), job({ status: 'waiting_on' }))).toMatch(/waits on nothing/);
    expect(waitEntryProblem(job({}), job({ status: 'waiting_on', wait: { for: 'x', since } }))).toMatch(/waits on nothing/);
  });
  it('with one, or staying on a wait it already has, it is not', () => {
    expect(waitEntryProblem(job({}), job({ status: 'waiting_on', wait: { for: 'x', since, on: { kind: 'grant' } } }))).toBeUndefined();
    const legacy = job({ status: 'waiting_on', wait: { for: 'x', since } });
    expect(waitEntryProblem(legacy, { ...legacy, wait: { ...legacy.wait!, nudgedAt: since } })).toBeUndefined();
  });
});

describe('the jobs a merged pull request wakes (issue #1245)', () => {
  const waiting = (id: string, on: WaitOn, repo = 'o/r'): Job =>
    ({ id, status: 'waiting_on', wait: { for: 'x', since, on }, source: { repo } }) as unknown as Job;
  it('those waiting on its merge, or on it at all, in its repository', () => {
    const jobs = [
      waiting('a', { kind: 'pull_request', number: 12, about: 'merge' }),
      waiting('b', { kind: 'pull_request', number: 12, about: 'review' }),
      waiting('c', { kind: 'pull_request', number: 13, about: 'merge' }),
      waiting('d', { kind: 'pull_request', number: 12, about: 'merge' }, 'x/y'),
      waiting('e', { kind: 'pull_request', repo: 'o/r', number: 12, about: 'merge' }, 'x/y'),
      waiting('f', { kind: 'outside', what: 'PR 12' }),
    ];
    const merged = settledBy({ type: 'job.pull_request_merged', data: { pullRequest: 'https://github.com/o/r/pull/12', part: false } })!;
    expect(merged.note).toBe('https://github.com/o/r/pull/12 was merged');
    expect(jobs.filter((j) => waitsFor(j, merged)).map((j) => j.id)).toEqual(['a', 'b', 'e']);
  });
});

describe('the jobs each dependency\'s event wakes (issue #1245, part 2)', () => {
  const waiting = (id: string, on: WaitOn, repo = 'o/r'): Job =>
    ({ id, status: 'waiting_on', wait: { for: 'x', since, on }, source: { repo } }) as unknown as Job;
  const jobs = [
    waiting('on-job', { kind: 'job', jobId: 'j1' }),
    waiting('on-other-job', { kind: 'job', jobId: 'j2' }),
    waiting('on-item', { kind: 'item', number: 9 }),
    waiting('on-item-elsewhere', { kind: 'item', repo: 'x/y', number: 9 }),
    waiting('on-question', { kind: 'question', questionId: 'q1' }),
    waiting('on-grant', { kind: 'grant' }),
    waiting('on-sandbox', { kind: 'approval', of: 'sandbox' }),
    waiting('on-template', { kind: 'approval', of: 'template' }),
    waiting('outside', { kind: 'outside', what: 'job j1' }),
    waiting('on-pr', { kind: 'pull_request', number: 12, about: 'merge' }),
    waiting('on-pr-checks', { kind: 'pull_request', repo: 'o/r', number: 12, about: 'checks' }),
    waiting('on-pr-elsewhere', { kind: 'pull_request', repo: 'x/y', number: 12, about: 'merge' }),
    { ...waiting('ran-again', { kind: 'job', jobId: 'j1' }), status: 'queued' } as Job,
  ];
  const woken = (e: Parameters<typeof settledBy>[0]) => {
    const s = settledBy(e);
    return s ? { note: s.note, jobs: jobs.filter((j) => waitsFor(j, s)).map((j) => j.id) } : undefined;
  };

  it('a job ending wakes the jobs waiting on it', () => {
    expect(woken({ type: 'job.finished', jobId: 'j1', data: { result: {} } })).toEqual({ note: 'job j1 finished', jobs: ['on-job'] });
    expect(woken({ type: 'job.failed', jobId: 'j1', data: { error: 'boom' } })).toEqual({ note: 'job j1 failed', jobs: ['on-job'] });
    expect(woken({ type: 'job.cancelled', jobId: 'j2', data: { reason: 'r' } })).toEqual({ note: 'job j2 was cancelled', jobs: ['on-other-job'] });
  });

  it('an item\'s issue closing wakes the jobs waiting on that item, in its repository', () => {
    expect(woken({ type: 'work_item.issue_closed', data: { key: 'https://github.com/o/r/issues/9', via: 'delivery' } }))
      .toEqual({ note: 'https://github.com/o/r/issues/9 was closed', jobs: ['on-item'] });
    expect(woken({ type: 'work_item.issue_closed', data: { key: 'https://github.com/x/y/issues/9', via: 'delivery' } })!.jobs).toEqual(['on-item-elsewhere']);
  });

  it('a waited pull request seen ended at a sync wakes the jobs waiting on it, in its repository (issue #1433)', () => {
    expect(woken({ type: 'job.waited_pull_request_ended', jobId: 'on-pr', data: { pullRequest: 'https://github.com/o/r/pull/12', state: 'closed' } }))
      .toEqual({ note: 'https://github.com/o/r/pull/12 was closed', jobs: ['on-pr', 'on-pr-checks'] });
    expect(woken({ type: 'job.waited_pull_request_ended', jobId: 'on-pr-elsewhere', data: { pullRequest: 'https://github.com/x/y/pull/12', state: 'merged' } }))
      .toEqual({ note: 'https://github.com/x/y/pull/12 was merged', jobs: ['on-pr-elsewhere'] });
  });

  it('the pull requests waits name, each once, in the repository each names or its job\'s own (issue #1433)', () => {
    expect(waitedPullRequests([...jobs, waiting('no-repo', { kind: 'pull_request', number: 3, about: 'merge' }, '')])).toEqual([
      { repo: 'o/r', number: 12, jobIds: ['on-pr', 'on-pr-checks'] },
      { repo: 'x/y', number: 12, jobIds: ['on-pr-elsewhere'] },
    ]);
  });

  it('a question answered, closed, dismissed or expired wakes the jobs waiting on it', () => {
    expect(woken({ type: 'question.answered', data: { questionId: 'q1', by: 'human', answer: 'yes' } })).toEqual({ note: 'question q1 was answered', jobs: ['on-question'] });
    for (const type of ['question.closed', 'question.dismissed', 'question.expired'] as const) {
      expect(woken({ type, data: { questionId: 'q1' } })!.jobs).toEqual(['on-question']);
    }
    expect(woken({ type: 'question.answered', data: { questionId: 'q2' } })!.jobs).toEqual([]);
  });

  it('a grant given or denied wakes only the job it is for, when it waits on a grant', () => {
    expect(woken({ type: 'vault.granted', jobId: 'on-grant', data: { job: 'on-grant', key: 'k', by: 'p' } })).toEqual({ note: 'a vault grant was given', jobs: ['on-grant'] });
    expect(woken({ type: 'vault.grant_denied', jobId: 'on-grant', data: { job: 'on-grant', key: 'k', by: 'p' } })).toEqual({ note: 'a vault grant was denied', jobs: ['on-grant'] });
    expect(woken({ type: 'vault.granted', jobId: 'on-job', data: { job: 'on-job', key: 'k', by: 'p' } })!.jobs).toEqual([]);
  });

  it('an action grant given or declined wakes the job whose step asked for it (issue #2206)', () => {
    const scope = { role: '1/hopper-action', action: 'eks:UpdateNodegroupConfig', resource: 'arn:aws:eks:us-west-1:1:nodegroup/c/g/*' };
    expect(woken({ type: 'vault.action_granted', jobId: 'on-grant', data: { job: 'on-grant', ...scope, by: 'p' } })).toEqual({ note: `an action grant (eks:UpdateNodegroupConfig on ${scope.resource}) was given`, jobs: ['on-grant'] });
    expect(woken({ type: 'vault.action_declined', jobId: 'on-grant', data: { job: 'on-grant', ...scope, by: 'p' } })!.jobs).toEqual(['on-grant']);
  });

  it('an approval wakes nothing here: the skill request\'s watch ends the wait with its answer (issue #998)', () => {
    expect(settledBy({ type: 'vault.sandbox_approved', jobId: 'on-sandbox', data: { request: 'r', template: 't', by: 'p' } })).toBeUndefined();
    expect(settledBy({ type: 'vault.approved', data: { template: 't', image: 'i', secrets: [], by: 'p' } })).toBeUndefined();
  });

  it('other events wake nothing', () => {
    expect(settledBy({ type: 'job.queued', jobId: 'j1', data: {} })).toBeUndefined();
    expect(settledBy({ type: 'job.finished', data: {} })).toBeUndefined();
  });
});

describe('a wait settled already as it starts (issue #1356)', () => {
  const ledger = (issues: Record<string, string>, pulls: Record<string, 'open' | 'merged' | 'closed'>) => ({
    get: (key: string) => (issues[key] ? { issueState: issues[key] } : undefined),
    byPullRequest: (url: string) => (pulls[url] ? { pullRequest: url, pullRequestState: pulls[url] } : undefined),
  });
  const l = ledger({ 'https://github.com/o/r/issues/45': 'closed', 'https://github.com/o/r/issues/46': 'open' },
    { 'https://github.com/o/r/pull/12': 'merged', 'https://github.com/o/r/pull/13': 'open' });

  it('an issue the ledger holds closed, or a pull request it holds merged, settles it', () => {
    expect(settledAlready({ kind: 'item', number: 45 }, 'o/r', l)).toEqual({ kind: 'item', repo: 'o/r', number: 45, note: 'https://github.com/o/r/issues/45 was closed' });
    expect(settledAlready({ kind: 'pull_request', repo: 'o/r', number: 12, about: 'merge' }, 'x/y', l))
      .toEqual({ kind: 'pull_request', repo: 'o/r', number: 12, note: 'https://github.com/o/r/pull/12 was merged' });
  });

  it('an open one, an unknown one, its checks or a review, or another kind of wait still waits', () => {
    expect(settledAlready({ kind: 'item', number: 46 }, 'o/r', l)).toBeUndefined();
    expect(settledAlready({ kind: 'item', number: 47 }, 'o/r', l)).toBeUndefined();
    expect(settledAlready({ kind: 'item', number: 45 }, undefined, l)).toBeUndefined();
    expect(settledAlready({ kind: 'pull_request', number: 13, about: 'merge' }, 'o/r', l)).toBeUndefined();
    expect(settledAlready({ kind: 'pull_request', number: 12, about: 'checks' }, 'o/r', l)).toBeUndefined();
    expect(settledAlready({ kind: 'outside', what: 'a release' }, 'o/r', l)).toBeUndefined();
  });
});
