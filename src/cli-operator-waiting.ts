// The waiting room from the command line (issue #3025, design.md "The waiting room"): `hopper waiting` lists the jobs in the
// room, each with why it waits; `hopper waiting release`, `hopper waiting hold` and `hopper waiting order` do what the UI's
// Release, Hold and room order do. The waiting room watcher (issue #3026): `hopper waiting trail` lists its acts, and
// `hopper waiting confirm` and `hopper waiting undo` answer one; `hopper waiting` shows each job's newest act (part 3). The
// room's ordering snapshots (issue #3374 part 2): `hopper waiting snapshot` reads one, `hopper waiting history` their history.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';

export const WAITING_USAGE = `  hopper waiting [list]                              the waiting room: each job in it, the room order first, with why it waits
                                                     (kind, reason), when blocked what on, and the watcher's newest act (lastAct)
  hopper waiting release <id>...                     release these jobs from the waiting room onto the active queue
  hopper waiting hold <id>...                        hold these waiting jobs in the waiting room until a person releases them
  hopper waiting order <id>...                       the room order: these jobs first, in this order; the others after them
  hopper waiting trail [<job id>]                    the waiting room watcher's acts, newest first: each with its kind, outcome
                                                     (applied, suggested, skipped), reason, trigger and level; of one job
  hopper waiting confirm <act id>                    confirm an act of the watcher: a suggestion is applied now
  hopper waiting undo <act id>                       undo an act of the watcher: an applied act is reverted, a suggestion dropped
  hopper waiting snapshot [<version>]                the room order now (or of that version): each job's position and the reasons
                                                     for it, the change that made the snapshot and its cause
  hopper waiting history [<job id>]                  the snapshots of the room order, newest first; with a job, its position in each`;

export function waitingCall(args: string[]): Call {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const [verb = 'list', ...rest] = positionals;
  if (verb === 'list' && rest.length === 0) return { role: 'viewer', path: '/api/waiting-room', pick: (r) => (r as { jobs: unknown[] }).jobs };
  if ((verb === 'release' || verb === 'hold' || verb === 'order') && rest.length > 0) return { role: 'operator', path: `/ui/api/waiting-room/${verb}`, body: async () => ({ jobIds: rest }) };
  if (verb === 'trail' && rest.length <= 1) return { role: 'viewer', path: `/api/waiting-room/watcher${rest[0] ? `?jobId=${encodeURIComponent(rest[0])}` : ''}`, pick: (r) => (r as { acts: unknown[] }).acts };
  if ((verb === 'confirm' || verb === 'undo') && rest.length === 1) return { role: 'operator', path: `/ui/api/waiting-room/watcher/acts/${encodeURIComponent(rest[0]!)}/${verb}`, body: async () => ({}) };
  if (verb === 'snapshot' && rest.length <= 1) return { role: 'viewer', path: `/api/waiting-room/order-snapshots/${encodeURIComponent(rest[0] ?? 'latest')}`, pick: (r) => (r as { snapshot: unknown }).snapshot };
  if (verb === 'history' && rest.length <= 1) return { role: 'viewer', path: `/api/waiting-room/order-snapshots${rest[0] ? `?jobId=${encodeURIComponent(rest[0])}` : ''}`, pick: (r) => (rest[0] ? (r as { places: unknown[] }).places : (r as { snapshots: unknown[] }).snapshots) };
  throw usage('waiting [list] | hopper waiting release|hold|order <id>... | hopper waiting trail [<job id>] | hopper waiting confirm|undo <act id> | hopper waiting snapshot [<version>] | hopper waiting history [<job id>]');
}
