// A job's dependencies as the job view shows them (issue #3552): each issue it depends on now — its item's text, read
// again when a person accepts a new text, its plan, or the waiting room watcher —, and what the dependency pass read of it.
// Open, unreadable and unmerged ones first: they hold the job, unless a person's release overrode one (issue #3555).
import type { RoomDependency } from '../../../src/domain/waiting-room.ts';

type Dependency = RoomDependency;

export interface DependencyLine { name: string; url: string; state: Dependency['state']; text: string }

const STATE_TEXT: Record<Dependency['state'], string> = {
  open: 'open: it holds the job', not_found: 'cannot be read: a person looks at it', unmerged: 'closed with no merged change: a person looks at it', ended: 'ended',
};
const ORDER: Record<Dependency['state'], number> = { open: 0, not_found: 1, unmerged: 1, ended: 2 };

/** What `d` says on the job view: its state, or that a person's release overrode it (issue #3555). */
const textOf = (d: Dependency): string => (d.overriddenBy ? `${d.state === 'unmerged' ? 'closed with no merged change' : d.state === 'not_found' ? 'cannot be read' : d.state}: overridden by ${d.overriddenBy}` : STATE_TEXT[d.state]);

/** One line for each dependency of `job`, open ones first, then as the job keeps them. */
export function dependencyLines(job: { dependsOn?: readonly Dependency[] }): DependencyLine[] {
  return (job.dependsOn ?? [])
    .map((d, i) => ({ d, i }))
    .sort((a, b) => (a.d.overriddenBy ? 2 : ORDER[a.d.state]) - (b.d.overriddenBy ? 2 : ORDER[b.d.state]) || a.i - b.i)
    .map(({ d }) => ({ name: `${d.repo}#${d.number}`, url: d.url, state: d.overriddenBy ? 'ended' : d.state, text: `${textOf(d)}${d.by === 'watcher' ? ' (linked by the watcher)' : ''}` }));
}
