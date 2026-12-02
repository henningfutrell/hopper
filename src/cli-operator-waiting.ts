// The waiting room from the command line (issue #3025, design.md "The waiting room"): `hopper waiting` lists the jobs in the
// room, each with why it waits; `hopper waiting release`, `hopper waiting hold` and `hopper waiting order` do what the UI's
// Release, Hold and room order do.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';

export const WAITING_USAGE = `  hopper waiting [list]                              the waiting room: each job in it, the room order first, with why it waits
                                                     (kind, reason) and, when blocked, what on
  hopper waiting release <id>...                     release these jobs from the waiting room onto the active queue
  hopper waiting hold <id>...                        hold these waiting jobs in the waiting room until a person releases them
  hopper waiting order <id>...                       the room order: these jobs first, in this order; the others after them`;

export function waitingCall(args: string[]): Call {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const [verb = 'list', ...rest] = positionals;
  if (verb === 'list' && rest.length === 0) return { role: 'viewer', path: '/api/waiting-room', pick: (r) => (r as { jobs: unknown[] }).jobs };
  if ((verb === 'release' || verb === 'hold' || verb === 'order') && rest.length > 0) return { role: 'operator', path: `/ui/api/waiting-room/${verb}`, body: async () => ({ jobIds: rest }) };
  throw usage('waiting [list] | hopper waiting release <id>... | hopper waiting hold <id>... | hopper waiting order <id>...');
}
