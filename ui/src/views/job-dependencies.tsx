// The issues a job depends on, on its view (issue #3552): each as a link, with what the dependency pass read of it last.
// None: no line.
import { dependencyLines } from '@/model/job-dependencies';
import type { Job } from '@/model/wire';

export function JobDependencies({ job }: { job: Job }) {
  const lines = dependencyLines(job);
  if (!lines.length) return null;
  return (
    <div className="flex gap-2 text-xs">
      <span className="w-20 shrink-0 text-muted-foreground">depends on</span>
      <ul data-slot="job-dependencies" className="min-w-0 space-y-0.5 break-words">
        {lines.map((l) => (
          <li key={l.name} data-state={l.state}>
            <a href={l.url} target="_blank" rel="noreferrer" className="font-mono underline underline-offset-4">{l.name}</a>{' '}
            <span className={l.state === 'ended' ? 'text-muted-foreground' : 'text-warn'}>{l.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
