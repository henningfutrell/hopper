// The plugin definition every print-mode agent executor shares (design.md "Print-mode agent executors"):
// cursor-agent, codex, opencode and omp differ only in their CLI, its default arguments and what they say
// about it. Each is opt-in, not in the built-in instances: the plugins config names it to use it, on any
// machine, a box of its agent's image among them (issue #865). The agent signs in on each machine it
// runs on: the hopper holds no credential of theirs.
import { join } from 'node:path';
import { createPrintAgentExecutor, PRINT_AGENT_HARNESS, type PrintAgent } from '../../executors/index.ts';
import type { PluginDefinition } from '../sdk.ts';

export interface PrintAgentOptions { bin: string; args: string[]; sshBin: string }

/** The CLI found at `path`, with its version against `oldest` (`x.y.z`): it runs whatever its version, so detection only says it (issue #3467). */
function versionDetail(path: string, version: string | undefined, oldest: string): string {
  const said = /\d+\.\d+\.\d+/.exec(version ?? '')?.[0];
  if (!said) return `${path}: its version cannot be read; the hopper supports ${oldest} and later`;
  const old = said.localeCompare(oldest, 'en', { numeric: true }) < 0;
  return `${path} (${version})${old ? `: older than ${oldest}, the oldest version the hopper supports` : ''}`;
}

/** `oldestVersion`: the oldest version of the CLI the hopper supports; with it, detection asks the CLI its version. */
export function printAgentPlugin(p: { id: PrintAgent; describe: string; bin: string; binIs: string; args: string[]; argsAre: string; oldestVersion?: string }): PluginDefinition<'executor', PrintAgentOptions> {
  return {
    id: p.id,
    role: 'executor',
    describe: p.describe,
    // Each turn's answer says the turn's model calls (issue #3019): its token use is kept as its harness's.
    harness: { harness: PRINT_AGENT_HARNESS[p.id], sources: ['print'] },
    options: (z) => z.object({
      bin: z.string().min(1).default(p.bin).meta({ commandBearing: true, description: p.binIs }),
      args: z.array(z.string()).default(p.args).meta({ commandBearing: true, description: p.argsAre }),
      sshBin: z.string().min(1).default('ssh').meta({ commandBearing: true, description: 'the ssh client, for ssh targets' }),
    }),
    async detect(sys, o) {
      const here = await sys.which(o.bin);
      if (here && p.oldestVersion) return { status: 'available', detail: versionDetail(here, await sys.version(here), p.oldestVersion) };
      return { status: 'available', detail: here ?? `${o.bin} is not on this machine: its jobs run only on machines that have it` };
    },
    create: (ctx, o) => createPrintAgentExecutor({
      agent: p.id, name: ctx.instanceName, bin: o.bin, args: o.args, sshBin: o.sshBin, sshControlDir: join(ctx.dataDir, 'ssh'),
      sshAuth: ctx.sshAuth, userEnv: ctx.userEnv,
      // A client target's link (issue #865), looked up at each call.
      client: (machine) => ctx.client(machine), ...(ctx.herdrInstall ? { herdrInstall: ctx.herdrInstall } : {}),
    }),
  };
}
