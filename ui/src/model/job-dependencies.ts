// A job's dependencies as the job view shows them (issue #3552): each issue it depends on now — its item's text, read
// again when a person accepts a new text, its plan, or the waiting room watcher —, and what the dependency pass read of it.
// Open and unreadable ones first: they hold the job.
import type { RoomDependency } from '../../../src/domain/waiting-room.ts';

type Dependency = RoomDependency;

export interface DependencyLine { name: string; url: string; state: Dependency['state']; text: string }

const STATE_TEXT: Record<Dependency['state'], string> = { open: 'open: it holds the job', not_found: 'cannot be read: a person looks at it', ended: 'ended' };
const ORDER: Record<Dependency['state'], number> = { open: 0, not_found: 1, ended: 2 };

/** One line for each dependency of `job`, open ones first, then as the job keeps them. */
export function dependencyLines(job: { dependsOn?: readonly Dependency[] }): DependencyLine[] {
  return (job.dependsOn ?? [])
    .map((d, i) => ({ d, i }))
    .sort((a, b) => ORDER[a.d.state] - ORDER[b.d.state] || a.i - b.i)
    .map(({ d }) => ({ name: `${d.repo}#${d.number}`, url: d.url, state: d.state, text: `${STATE_TEXT[d.state]}${d.by === 'watcher' ? ' (linked by the watcher)' : ''}` }));
}
