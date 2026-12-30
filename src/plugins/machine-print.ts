// The hopper's own print runs on a machine (issue #3544): the TL;DR, the fences, triage and completion model reviews run
// `claude -p` where a Claude account is signed in, as a claude-cli escalation level does — not in the hopper's own process,
// whose container holds no Claude sign-in. The machine is picked as for a level that names none (issue #442): the only one
// that can run claude, else the default escalation machine; none: an error that says why and how to fix it. On a client
// target its client runs claude (`POST /level`, the same lockdown); on an ssh target through its connection in a fresh
// private dir (`ON_MACHINE`); on this machine, here.
import { mkdirSync } from 'node:fs';
import type { z } from 'zod';
import { clientLevel, type ClientTransport } from '../executors/client.ts';
import { commandOn, type CommandExecutorOptions } from '../executors/command.ts';
import { pickMachine } from '../domain/machine-pick.ts';
import type { MachineSnapshot } from '../domain/types.ts';
import { claudePrint, failureOf, ON_MACHINE, parsePrint, type ClaudePrintOptions, type Ran } from './claude-print.ts';

export interface MachinePrintOptions {
  /** Every machine now (the plugin host's). */
  machines: () => Promise<readonly MachineSnapshot[]>;
  /** The default escalation machine, when one is set. */
  escalationMachine: () => string | undefined;
  /** A client target's transport, while it is dialled in. */
  client: (machine: string) => ClientTransport | undefined;
  sshAuth: CommandExecutorOptions['sshAuth'];
  sshControlDir: string;
  sshBin?: string;
  /** The run on this machine or through ssh. Default: `claudePrint`. */
  print?: typeof claudePrint;
}

/** Why no machine runs the hopper's own claude calls, and how to fix it. */
export const noMachine = (why: string): string => `no machine runs claude for the hopper's own calls: ${why}`;

const jsonOf = (stdout: string): unknown => { try { return JSON.parse(stdout); } catch { return undefined; } };

/** A `claudePrint` that runs on the picked machine. Never throws. */
export function createMachinePrint(o: MachinePrintOptions): typeof claudePrint {
  const print = o.print ?? claudePrint;
  return async <T extends object>(options: ClaudePrintOptions, schema: z.ZodType<T>, prompt: string, signal: AbortSignal): Promise<Ran<T> | { error: string }> => {
    try {
      const fallback = o.escalationMachine();
      const machines = await o.machines();
      const picked = pickMachine({ reach: 'no-container', machines, ...(fallback ? { fallback } : {}) });
      if ('none' in picked) return { error: noMachine(picked.none) };
      const id = picked.machine;
      const m = machines.find((x) => x.id === id);
      if (!m || !m.online || m.containerImage) return { error: noMachine(`machine ${id} cannot run claude now`) };
      if (m.client) {
        const t = o.client(id);
        if (!t) return { error: `machine ${id}: client ${id} is not dialled in` };
        if (signal.aborted) return { error: 'aborted' };
        const r = await clientLevel(t, { model: options.model, ...(options.effort ? { effort: options.effort } : {}), jsonSchema: options.jsonSchema, prompt }, options.timeoutMs);
        if (signal.aborted) return { error: 'aborted' };
        if (r.code === 124) return { error: `timeout: machine ${id}: claude timed out after ${options.timeoutMs} ms` };
        if (r.code !== 0) return { error: `machine ${id}: claude exited ${r.code}: ${failureOf(r.stderr, r.stdout)}` };
        const parsed = parsePrint(r.stdout, schema);
        if (!('error' in parsed)) options.onResult?.(jsonOf(r.stdout));
        return parsed;
      }
      if (!m.ssh) return await print(options, schema, prompt, signal);
      mkdirSync(o.sshControlDir, { recursive: true, mode: 0o700 });
      const wrap = (argv: string[]) => commandOn(m, ['sh', '-c', ON_MACHINE, 'sh', ...argv], {
        sshControlDir: o.sshControlDir, sshAuth: o.sshAuth, ...(o.sshBin ? { sshBin: o.sshBin } : {}),
      });
      return await print({ ...options, wrap }, schema, prompt, signal);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  };
}
