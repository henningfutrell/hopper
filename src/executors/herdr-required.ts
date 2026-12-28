// The herdr guard (issue #3477, design.md "omp needs herdr"): omp runs only on a machine where herdr is installed. The
// check runs through the machine's own connection — this machine, ssh, or a client target's `/turn` — before each omp
// turn, and before an edit of the plugins config that would let omp run there. It looks where every herdr call does.
import type { HerdrInstall } from '../domain/herdr-install.ts';
import type { MachineSnapshot } from '../domain/types.ts';
import type { PrintAgent } from './print-agents.ts';
import type { Ran } from './command.ts';
import { runOnMachine, type MachineRunHost } from './run-on.ts';
import { REMOTE_PATH } from './ssh.ts';

/** The print-mode agents that run only where herdr is installed: also the ids of their executor plugins. */
const NEEDS_HERDR: readonly PrintAgent[] = ['omp'];
export const requiresHerdr = (plugin: string | undefined): boolean => (NEEDS_HERDR as readonly (string | undefined)[]).includes(plugin);

const CHECK_MS = 15_000;
const YES = 'hopper-herdr-installed', NO = 'hopper-herdr-missing';
const SCRIPT = `${REMOTE_PATH}; if [ -x "$HOME/.local/share/hopper/herdr/current/herdr" ] || command -v herdr >/dev/null 2>&1; then echo ${YES}; else echo ${NO}; fi`;

/**
 * What a refusal says: the known cause `herdr-required` reads its first words. `then`: what to do
 * once herdr is there. `install`: the line that installs it there (issue #3483); absent, only where herdr comes from.
 */
export const herdrRequiredError = (executor: string, machine: string, then: string, install?: HerdrInstall): string =>
  `herdr is required: ${executor} does not run on ${machine}, because herdr is not installed there. ${install ? `Run this on that machine, or ask its user to run it: ${install.command} — then ${then}.` : `Install herdr on that machine (https://herdr.dev), or ask its user to install it, then ${then}.`}`;

/** Whether herdr is missing on the machine `run` runs a script on. Rejects when the machine did not say. */
export async function herdrMissing(run: (script: string, timeoutMs: number) => Promise<Ran | 'aborted' | 'timeout'>): Promise<boolean> {
  const r = await run(SCRIPT, CHECK_MS);
  if (r === 'aborted') throw new Error('aborted');
  if (r === 'timeout') throw new Error(`the check for herdr did not end within ${CHECK_MS / 1000} s`);
  if (r.stdout.includes(NO)) return true;
  if (r.stdout.includes(YES)) return false;
  throw new Error(`the check for herdr gave no answer: ${r.stderr.trim().slice(-300) || `exit ${r.exitCode}`}`);
}

/** The same by a machine's id, for an edit of the plugins config; no id: this machine, before it is added. A container target has none. */
export function herdrMissingBy(host: MachineRunHost, machines: () => Promise<readonly MachineSnapshot[]>): (id?: string) => Promise<boolean> {
  return async (id) => {
    const m = id === undefined ? { id: 'this machine', label: '', maxLanes: 0, online: true, executors: [] } : (await machines()).find((x) => x.id === id);
    if (!m) throw new Error(`machine ${id} is not attached`);
    if (m.containerImage) return true;
    return herdrMissing((script, timeoutMs) => runOnMachine(host, m, script, timeoutMs, new AbortController().signal));
  };
}
