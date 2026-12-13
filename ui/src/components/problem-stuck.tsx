// A stuck problem on the Failures view (issue #3348): nothing saw its cause for a while, so it lets one probe job through;
// and who resolved a problem: a person, its check, or its probe job.
import { useNow } from '@/hooks/use-now';
import { ago } from '@/model/format';
import { plural } from '@/model/failures';
import type { ProblemView } from '@/model/wire';

const RESOLVED_BY: Record<NonNullable<ProblemView['resolvedBy']>, string> = { user: 'by a person', check: 'by its check', probe: 'by its probe job, which finished' };

/** A stuck problem (issue #3348): nothing saw its cause for a while, so it lets one probe job through. */
export function ProblemStuck({ p }: { p: ProblemView }) {
  const now = useNow();
  return (
    <div data-slot="stuck" className="rounded bg-warn/5 px-2 py-1.5 text-xs text-warn">
      Stuck: its cause was not seen since {ago(p.confirmedAt ?? p.openedAt, now)}.{' '}
      {p.probe ? 'One probe job runs now: if it finishes, the problem resolves by itself.' : 'It lets one probe job through soon: if that job finishes, the problem resolves by itself.'}
      {(p.probes ?? 0) > 0 && ` ${plural(p.probes ?? 0, 'probe')} failed the same way.`}
    </div>
  );
}


/** Who resolved a problem, in words. */
export const resolvedByText = (p: ProblemView): string => RESOLVED_BY[p.resolvedBy ?? 'user'];
