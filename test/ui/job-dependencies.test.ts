// The job view's dependencies (issue #3552): each issue the job depends on now, as its item's accepted text and its plan
// name them, and what the dependency pass read of each last.
import { describe, expect, it } from 'vitest';
import { dependencyLines } from '../../ui/src/model/job-dependencies.ts';

describe('job dependencies (issue #3552)', () => {
  it('names each dependency with its state, open ones first, and says who linked one', () => {
    expect(dependencyLines({
      dependsOn: [
        { repo: 'octo/app', number: 1, url: 'https://github.com/octo/app/issues/1', state: 'ended' },
        { repo: 'octo/app', number: 6, url: 'https://github.com/octo/app/issues/6', state: 'open' },
        { repo: 'octo/app', number: 7, url: 'https://github.com/octo/app/issues/7', state: 'not_found', by: 'watcher' },
      ],
    })).toEqual([
      { name: 'octo/app#6', url: 'https://github.com/octo/app/issues/6', state: 'open', text: 'open: it holds the job' },
      { name: 'octo/app#7', url: 'https://github.com/octo/app/issues/7', state: 'not_found', text: 'cannot be read: a person looks at it (linked by the watcher)' },
      { name: 'octo/app#1', url: 'https://github.com/octo/app/issues/1', state: 'ended', text: 'ended' },
    ]);
  });

  it('a job with no dependencies has no lines', () => {
    expect(dependencyLines({})).toEqual([]);
  });
});
