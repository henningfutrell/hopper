// A job's policy decision on its job page (issue #3020 part 2): the model the routing policy chose, each choice applied or
// advisory only with why, its caps, the rules that fired and the record versions. Absent when no rule fired at intake.
import { Route } from 'lucide-react';
import { Panel } from '@/components/panel';
import { decisionLines } from '@/model/routing-policy';
import type { Job } from '@/model/wire';

export function JobPolicy({ job }: { job: Job }) {
  const d = job.spec.routingPolicy;
  if (!d) return null;
  const l = decisionLines(d);
  return (
    <Panel title="Routing policy" icon={Route} bodyClassName="space-y-0.5 p-3 text-sm">
      <div data-slot="job-policy-model" className="font-medium">{l.model}</div>
      {l.why.map((w) => <div key={w} data-slot="job-policy-why" className="text-xs text-muted-foreground">{w}</div>)}
      {l.strategy && <div data-slot="job-policy-strategy" className="text-xs">{l.strategy}</div>}
      {l.choices.map((c) => <div key={c} data-slot="job-policy-choice" className="text-xs">{c}</div>)}
      {l.caps && <div data-slot="job-policy-caps" className="text-xs text-muted-foreground">{l.caps}</div>}
      {l.shadow && <div data-slot="job-policy-shadow" className="text-xs text-muted-foreground">{l.shadow}</div>}
      <div data-slot="job-policy-fired" className="text-xs text-muted-foreground">{l.fired}</div>
      <div data-slot="job-policy-versions" className="text-xs text-muted-foreground">{l.versions}</div>
    </Panel>
  );
}
