// Interactive omp in hopper's own herdr session; the print-mode omp plugin remains independent.
import { createHerdrClaudeExecutor, type HerdrClient } from '../../../executors/herdr/index.ts';
import type { PluginDefinition } from '../../sdk.ts';
import { herdrClients } from '../herdr-clients.ts';

export interface HerdrOmpOptions {
  bin: string;
  ompBin: string;
  session: string;
  yolo: boolean;
  args: string[];
  unattended: boolean;
  jobWorktrees: boolean;
  sharedDependencies: boolean;
  pollMs: number;
  idleNudgeMs: number;
  promptSteadyMs: number;
}

/** Permission bypass belongs to the instance's yolo choice, never a contradictory argument. */
export function ompArgsFor(yolo: boolean, args: readonly string[]): string[] {
  const other: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (/^(?:--auto-approve|--yolo|--dangerously-skip-permissions|--allow-dangerously-skip-permissions|--approval-mode)(?:=|$)/.test(arg)) {
      if (arg === '--approval-mode') i++;
      continue;
    }
    other.push(arg);
  }
  return [...(yolo ? ['--auto-approve'] : ['--approval-mode', 'always-ask']), ...other];
}

export function herdrOmpPlugin(seam?: HerdrClient, sessionSeams?: Readonly<Record<string, HerdrClient>>): PluginDefinition<'executor', HerdrOmpOptions> {
  return {
    id: 'herdr-omp',
    role: 'executor',
    describe: "omp in a pane of hopper's own herdr session, one tab per job",
    harness: { harness: 'omp', sources: ['log'] },
    options: (z) => z.object({
      bin: z.string().min(1).default('herdr').meta({ commandBearing: true, description: 'the herdr CLI' }),
      ompBin: z.string().min(1).default('omp').meta({ commandBearing: true, description: 'the omp CLI checked during detection; herdr starts omp by name from the job machine\'s PATH, not this override' }),
      session: z.string().min(1).refine((s) => s !== 'default', 'must not be the default herdr session').default('hopper'),
      yolo: z.boolean().default(true).meta({ commandBearing: true, description: 'yolo: omp runs tools without asking (--auto-approve). Off: bypass arguments are removed and omp asks for permission' }),
      args: z.array(z.string()).default([]).meta({ commandBearing: true, description: 'omp arguments; yolo decides permission bypass, not these arguments' }),
      unattended: z.boolean().default(true).meta({ description: 'unattended startup; Claude-specific setup and trust dialogs are never used for omp' }),
      jobWorktrees: z.boolean().default(true).meta({ description: 'run each job in its own git worktree when its work tree is the repository root' }),
      sharedDependencies: z.boolean().default(true).meta({ description: 'share node_modules for job worktrees with the same package-lock.json' }),
      pollMs: z.number().int().positive().default(1000),
      idleNudgeMs: z.number().int().positive().default(20000),
      promptSteadyMs: z.number().int().positive().default(2000).meta({ description: 'how long the omp input stays ready at startup before the first prompt is sent' }),
    }),
    async detect(sys, o) {
      if (seam) return { status: 'available', detail: 'herdr seam (tests)' };
      const herdr = await sys.which(o.bin);
      if (!herdr) return { status: 'unavailable', reason: `herdr not found: ${o.bin}` };
      const omp = await sys.which(o.ompBin);
      if (!omp) return { status: 'unavailable', reason: `omp not found: ${o.ompBin}` };
      return { status: 'available', detail: `${herdr}, ${omp}` };
    },
    create(ctx, o) {
      return createHerdrClaudeExecutor({
        ...herdrClients(ctx, o, seam, sessionSeams), agentKind: 'omp',
        clock: ctx.clock, claudeArgs: ompArgsFor(o.yolo, o.args), trustWorkdir: false, yolo: o.yolo, unattended: o.unattended,
        jobWorktrees: o.jobWorktrees, sharedDependencies: o.sharedDependencies,
        pollMs: o.pollMs, idleNudgeMs: o.idleNudgeMs, promptSteadyMs: o.promptSteadyMs,
      });
    },
  };
}

export default herdrOmpPlugin();
