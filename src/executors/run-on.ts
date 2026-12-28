// A script the hopper runs on a machine outside a job's turn, through the machine's own connection: this machine, ssh, or
// a client target's `/turn` (issues #3456 part 3, #3477).
import type { MachineSnapshot } from '../domain/types.ts';
import { clientTurn, type ClientTransport } from './client.ts';
import { commandOn, run, type Ran } from './command.ts';
import type { SshAuth } from './ssh.ts';

export interface MachineRunHost {
  sshAuth: () => SshAuth; sshControlDir: string;
  /** Over the daemon's environment for what runs on this machine: the user's CLI config dirs. */
  userEnv: Readonly<Record<string, string>>;
  client(machine: string): ClientTransport | undefined;
}

/** `sh -c script` on `m`. Rejects when the machine cannot be reached. */
export async function runOnMachine(host: MachineRunHost, m: MachineSnapshot, script: string, timeoutMs: number, signal: AbortSignal): Promise<Ran | 'aborted' | 'timeout'> {
  if (!m.client) {
    const [file, args] = commandOn(m, ['sh', '-c', script], { sshAuth: host.sshAuth, sshControlDir: host.sshControlDir });
    return run(file, args, timeoutMs, signal, host.userEnv);
  }
  const t = host.client(m.id);
  if (!t?.link()) throw new Error('its client is not dialled in');
  const r = await clientTurn(t, script, timeoutMs, signal);
  return r.timedOut ? 'timeout' : { exitCode: r.code, stdout: r.stdout, stderr: r.stderr };
}
