// A held job's next actions (issue #3403, design.md "Next actions of a held job"): for the reason a job is held, the
// exact operator command that clears that hold, the route it posts, and who may run it. `hopper job show` and
// `hopper queue list` print them, so a person or an agent with no prior context knows what to do. Pure.
import { GATE_HOLD } from './blast-radius.ts';
import { QUARANTINED_HOLD, STAMP_MISMATCH, STAMP_MISSING } from './trust-stamp.ts';

/** One way to clear a hold: what it does, the operator command, the route, and who may run it. */
export interface NextAction {
  does: string;
  command: string;
  route: string;
  who: string;
}

/** Who may run an operator action that is a box action (src/http/ui/box-actions.ts). */
export const OPERATOR_BOX_WHO = 'a person with the operator or admin role: in the UI, by the operator CLI in the hopper\'s container, or an agent with an API token of such a grant minted with --box (a box action). Never a job\'s own proxy token';
/** Who may run an operator action that is no box action. */
export const OPERATOR_WHO = 'a person with the operator or admin role: in the UI, by the operator CLI in the hopper\'s container, or an agent with an API token of such a grant. Never a job\'s own proxy token';
/** Who may run an admin action. */
export const ADMIN_WHO = 'the hopper\'s admin: in the UI, by the operator CLI in the hopper\'s container, or an agent with an API token of an admin\'s grant';

const job = (id: string, verb: string, does: string, who = OPERATOR_BOX_WHO): NextAction =>
  ({ does, command: `hopper job ${verb} ${id}`, route: `POST /ui/api/jobs/${id}/${verb}`, who });
const cancel = (id: string): NextAction => job(id, 'cancel', 'end the job cancelled, with no work done', OPERATOR_WHO);

/** The intake approval of the item's request card: the key is the item's key, as `hopper intake list` shows it. */
const intakeApprove: NextAction = {
  does: 'approve its item\'s request card: the job starts with the text approved',
  command: 'hopper intake list, then hopper intake approve <key>', route: 'POST /ui/api/sources/<source>/intake', who: OPERATOR_BOX_WHO,
};

/**
 * A hold reason as this build writes it. A job held before issue #3502 kept its reason with an em-dash after `held`;
 * the next Decision writes it again, and until then it reads as the new one.
 */
const current = (reason: string | undefined): string | undefined => reason?.replace(': held — ', ': held; ');

/** Whether `reason` is a hold the job's trust stamp gives: one that ends as soon as the stamp lets the job start. */
export const isStampHold = (kept: string | undefined): boolean => {
  const reason = current(kept);
  return reason === QUARANTINED_HOLD || reason === STAMP_MISSING || reason === STAMP_MISMATCH || (reason ?? '').startsWith('trust stamp ');
};

/**
 * The actions that clear the hold `reason` of job `id`, first the one that lets it start. A hold that ends by itself (a
 * free lane, a budget, a machine) gives only the cancel, after a line that says it ends by itself.
 */
export function holdActions(id: string, kept: string | undefined): NextAction[] {
  const reason = current(kept);
  if (!reason) return [];
  if (reason === QUARANTINED_HOLD) return [job(id, 'unquarantine', 'lift the quarantine: the job gets its trust level from before it back'), cancel(id)];
  if (reason === STAMP_MISSING || reason === STAMP_MISMATCH) {
    return [cancel(id), { ...job(id, 'rerun', 'after the cancel, run its item again: the new job gets a new trust stamp', OPERATOR_BOX_WHO) }];
  }
  if (reason.startsWith('trust stamp ')) {
    if (reason.includes('approves its trust on the job')) return [job(id, 'approve-trust', 'approve its trust: the stamp goes back to the level before Jev\'s check, a deny or an edit lowered it'), cancel(id)];
    if (reason.includes('intake strictness')) {
      return [{ does: 'lower the intake strictness, so its trust level is enough to start', command: 'the UI: Settings → Intake (intake strictness)', route: 'POST /ui/api/intake-strictness', who: ADMIN_WHO }, cancel(id)];
    }
    return [intakeApprove, cancel(id)];
  }
  if (reason.startsWith('queued before trusted origins')) return [intakeApprove, cancel(id)];
  if (reason.startsWith('its item changed since the snapshot')) {
    return [job(id, 'keep-original', 'run the original text'), job(id, 'accept-new-text', 'run the new text (the owner only, as Access decides)'), cancel(id)];
  }
  if (reason.startsWith('awaiting acceptance')) {
    return [{ does: 'let it through the queue gate', command: `hopper job accept ${id}`, route: 'POST /ui/api/queue/order', who: OPERATOR_WHO }, cancel(id)];
  }
  if (reason.startsWith('held by problem: ')) {
    return [{ does: 'let the problem\'s held jobs run now (the problem stays open), or resolve the problem', command: 'hopper problem list, then hopper problem release <problem id> or hopper problem resolve <problem id>', route: 'POST /ui/api/failures/problems/<problem id>/release', who: OPERATOR_BOX_WHO }, cancel(id)];
  }
  if (reason.startsWith(GATE_HOLD)) return [job(id, 'gate-pass', 'let it through the blast-radius gate', ADMIN_WHO), cancel(id)];
  return [{ does: 'nothing to do by hand: the hold ends by itself when its cause ends (a free lane, a machine, a budget, a sandbox)', command: `hopper job show ${id}`, route: `GET /api/jobs/${id}`, who: 'anyone who can read the queue (viewer role)' }, cancel(id)];
}
