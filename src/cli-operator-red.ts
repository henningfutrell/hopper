// The health list from the command line (issue #3341, design.md "The health list"): `hopper red` prints every current red
// item across the hopper, each with its cause and a suggested fix, from GET /api/red — the same list the API, the UI page
// and an agent with a grant read. `--red` leaves out the cleared items; the exit code is 1 while an item is red, so a
// script or a driving bot can check it. `hopper red settings` prints the knobs.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';
import type { RedList } from './domain/red.ts';

export const RED_USAGE = `  hopper red [--red]                                 the health list: every red item across the hopper — its source, part, severity,
                                                     what failed, first and last seen, count, cause and suggested fix; --red: no
                                                     cleared items. Exit 1 while an item is red
  hopper red settings                                the health list settings: the sources off, criticalAt, clearedMinutes, windowHours`;

export function redCall(args: string[]): Call {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { red: { type: 'boolean' } } });
  if (positionals.length === 0) {
    return {
      role: 'viewer', path: '/api/red',
      pick: (r) => (values.red ? { ...(r as RedList), items: (r as RedList).items.filter((i) => i.clearedAt === undefined) } : r),
      exit: (r) => ((r as RedList).red > 0 ? 1 : 0),
    };
  }
  if (positionals[0] === 'settings' && positionals.length === 1 && !values.red) return { role: 'viewer', path: '/api/red-settings' };
  throw usage('red [--red] | hopper red settings');
}
