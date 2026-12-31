// local: this laptop as the one machine (glossary "Machine"), named after the instance (`local`:
// lanes are stored under it). `lanes` is the lane count — a lane has no options of its own.
// `executors`, when given, narrows what runs here (issue #58: a `command` job goes to its target only).
// `session`, when given, is the herdr session its jobs run in, which the hopper starts when it is not
// running (issue #260); absent, the herdr-claude instance's own. `workTree`: its jobs' work tree (issues #324, #361);
// `workTrees`: a work tree per repository (issue #691).
// `reservedLanes`: lanes kept for jobs pinned to it (issue #372).
// `elbowIns`: lanes specialty jobs may start past its lane cap at once (issue #762).
// `windows`: it is a Windows machine, which alone takes a job with a Windows label (issue #1350).
// `usageLimits`: its own usage limits, in place of the user's (issue #1860).
// `diskLowBelowGiB` / `diskLowBelowPercent`: when its disk is low and it takes no new job (issue #410).
// `memoryFloorGiB` / `memoryPerJobGiB`: its memory floor (issue #2291).
// `jobMemoryMaxGiB` / `jobCpuPercent`: its limits for each job's scope (issue #2498).
// `reapEveryMinutes` / `scratchMaxAgeHours`: how the sweep treats it (issue #410); `retain<Status>Hours`: how long an
// ended job's work stays, by the status it ended in (issue #2494); `pruneAfterDays`: the storage prune's age (issue #2494);
// `trimAboveGiB`: the freed GiB after which the sweep runs fstrim (issue #2494); `cacheCap<Kind>GiB`: each kind of
// cache's cap, over which the sweep empties it while no job is there (issue #2494); `diskBudgetGiB`: its own disk budget;
// `sweepDryRun`: the sweep removes nothing there and says what it would remove (issue #2494).
import { createLocalMachineSource } from '../../../machines/index.ts';
import { ensureHerdrSession, sessionProblem } from '../../../executors/herdr/index.ts';
import type { PluginDefinition } from '../../sdk.ts';
import { diskLowOf, diskLowShape, jobLimitsOf, jobLimitsShape, memoryFloorOf, memoryFloorShape, elbowInsOption, reservedLanesOption, sweepOf, sweepShape, usageLimitsOf, usageLimitsOption, windowsOf, windowsOption, workTreeOption, workTreesOption } from '../attached.ts';
import type { UsageLimitPair } from '../../../domain/usage.ts'; import type { ResourceReading } from '../../../domain/types.ts';

export interface LocalOptions {
  lanes: number; reservedLanes?: number; elbowIns?: number; windows?: boolean; usageLimits?: UsageLimitPair; executors?: string[]; session?: string; workTree?: string; workTrees?: Record<string, string>; diskLowBelowGiB?: number; diskLowBelowPercent?: number; diskCriticalBelowGiB?: number; diskCriticalBelowPercent?: number;
  reapEveryMinutes?: number; scratchMaxAgeHours?: number; memoryFloorGiB?: number; memoryPerJobGiB?: number; jobMemoryMaxGiB?: number; jobCpuPercent?: number;
  retainFinishedHours?: number; retainFailedHours?: number; retainCancelledHours?: number; retainRejectedHours?: number; pruneAfterDays?: number; trimAboveGiB?: number; diskBudgetGiB?: number; sweepDryRun?: boolean;
  cacheCapNugetGiB?: number; cacheCapGradleGiB?: number; cacheCapGoGiB?: number; cacheCapNpmGiB?: number; cacheCapPnpmGiB?: number; cacheCapYarnGiB?: number; cacheCapPipGiB?: number;
}

/** Starts this machine's herdr session when it is not running; rejects with the reason. */
export type StartSession = (session: string, userEnv: Readonly<Record<string, string>>) => Promise<unknown>;

export const startHerdrSession: StartSession = (session, userEnv) => ensureHerdrSession({ bin: 'herdr', session, userEnv });

/** The plugin. `start` (tests, `UserSeams.herdrSession`) replaces starting the herdr session; `resources` (`UserSeams.localResources`) the meter. */
export function localPlugin(start: StartSession = startHerdrSession, resources?: () => ResourceReading | undefined): PluginDefinition<'machine-source', LocalOptions> {
  return {
    id: 'local',
    role: 'machine-source',
    describe: 'This machine, running every registered executor (or the `executors` named) on up to `lanes` lanes at once',
    options: (z) => z.object({
      lanes: z.number().int().min(0).default(4).meta({ description: 'concurrent jobs on this machine' }),
      reservedLanes: reservedLanesOption(z),
      elbowIns: elbowInsOption(z),
      windows: windowsOption(z),
      usageLimits: usageLimitsOption(z),
      executors: z.array(z.string().min(1)).optional().meta({ description: 'executor instances that run on this machine; absent: every registered one' }),
      session: z.string().min(1).superRefine((s, c) => { const p = sessionProblem(s); if (p) c.addIssue({ code: 'custom', message: p }); }).optional()
        .meta({ description: 'the herdr session jobs here run in, started by the hopper; absent: the herdr executor instance\'s own' }),
      workTree: workTreeOption(z),
      workTrees: workTreesOption(z),
      ...diskLowShape(z), ...memoryFloorShape(z), ...jobLimitsShape(z),
      ...sweepShape(z),
    }),
    async detect() { return { status: 'available' }; },
    create: (ctx, o) => createLocalMachineSource({
      id: ctx.instanceName, maxLanes: o.lanes, ...(o.reservedLanes !== undefined ? { reservedLanes: o.reservedLanes } : {}),
      ...(o.elbowIns !== undefined ? { elbowIns: o.elbowIns } : {}), ...windowsOf(o), ...usageLimitsOf(o), ...(o.workTree !== undefined ? { workTree: o.workTree } : {}),
      ...(o.workTrees !== undefined ? { workTrees: o.workTrees } : {}),
      diskLow: () => diskLowOf(o), sweep: () => sweepOf(o), memoryFloor: () => memoryFloorOf(o), jobLimits: () => jobLimitsOf(o), logger: ctx.logger, ...(resources ? { resources } : {}),
      executors: o.executors ? () => ctx.executors().filter((x) => o.executors!.includes(x)) : ctx.executors,
      ...(o.session ? {
        session: o.session,
        ensureSession: () => start(o.session!, ctx.userEnv),
      } : {}),
    }),
  };
}

export default localPlugin();
