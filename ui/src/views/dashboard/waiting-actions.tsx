// A waiting job's actions on the Dashboard's Waiting panel (issue #3503), the blast-radius gate's Let through (issue #542),
// and the question a job on a question waits on.
import { useState } from 'react';
import { Check, DoorOpen, Ellipsis } from 'lucide-react';
import { Confirm } from '@/components/confirm';
import { RejectButton } from '@/components/reject';
import { Button } from '@/components/ui/button';
import { gateHoldText, heldAtGate } from '@/model/blast-radius';
import { goalOf } from '@/model/job';
import { raisedName } from '@/model/questions';
import { REVIEW_KINDS } from '@/model/reviews';
import type { Job } from '@/model/wire';
import { act, useHopper } from '@/store';
import { useCanAdmin, useQuestions } from '@/store/selectors';
import { AskButton, CancelButton, OperatorLedButton } from './lanes';

/**
 * Issue #542: a job held at the blast-radius gate runs on a gated machine only once a person lets it through. An admin
 * does, after a confirmation that says what it widens; anyone else sees the hold and no button.
 */
export function GatePassButton({ job }: { job: Job }) {
  const admin = useCanAdmin();
  const machines = useHopper((s) => s.machines);
  if (!admin || !heldAtGate(job)) return null;
  return (
    <Confirm title="Let this job through the gate?" action="Let it through" onConfirm={() => act(`/ui/api/jobs/${job.id}/gate-pass`, {}, 'Job let through the gate')}
      description={<>“{goalOf(job)}”. {gateHoldText(job.holdReason ?? '', machines)}</>}>
      <Button size="xs" variant="outline" data-slot="gate-pass" title="Let through the blast-radius gate: it may run on a gated machine"><DoorOpen />Let through</Button>
    </Confirm>
  );
}

/** The open question a job on a question waits on (issue #3503): shown here, so Attention need not list it again. */
export function WaitingQuestion({ job }: { job: Job }) {
  const q = useQuestions().find((x) => x.jobId === job.id);
  if (!q) return null;
  return (
    <a href="#questions" data-slot="waiting-question" className="line-clamp-2 text-xs [overflow-wrap:anywhere] hover:underline" title={q.text}>
      {raisedName(q.raisedBy)} asks: {q.text}
    </a>
  );
}

/**
 * A waiting job's actions (issue #3503): the ones that let it go on stay in its row; Reject, the asks for a review item
 * and Operator-led sit behind More, so a narrow card never wraps five buttons. They stay mounted while folded: a confirm
 * they opened keeps its state.
 */
export function WaitingActions({ job, approve, authed }: { job: Job; approve: boolean; authed: boolean }) {
  const [more, setMore] = useState(false);
  return (
    <div data-slot="waiting-actions" className="flex flex-wrap items-center gap-1.5 pl-7 empty:hidden">
      {job.accepted === false && <a href="#jobs/queue" className="text-xs text-warn hover:underline">accept in Queue →</a>}
      {job.originPending && <a href="#intake" className="text-xs text-warn hover:underline" title="Its issue waits as a request card in Intake">approve in Intake →</a>}
      <GatePassButton job={job} />
      {approve && <Button size="xs" variant="outline" onClick={() => act(`/ui/api/jobs/${job.id}/approve`, {}, 'Job approved')}><Check />Approve</Button>}
      {authed && <>
        <span data-slot="waiting-more" hidden={!more} className="contents">
          <RejectButton job={job} />
          {REVIEW_KINDS.map((k) => <AskButton key={k} job={job} kind={k} />)}
          <OperatorLedButton job={job} />
        </span>
        <Button size="xs" variant="ghost" className="text-muted-foreground" aria-expanded={more} data-slot="waiting-more-toggle"
          title={more ? 'Hide the other actions' : 'Reject, ask for a proposal or research, or claim as operator-led'} onClick={() => setMore((v) => !v)}>
          <Ellipsis />{more ? 'Less' : 'More'}
        </Button>
      </>}
      <CancelButton job={job} />
    </div>
  );
}
