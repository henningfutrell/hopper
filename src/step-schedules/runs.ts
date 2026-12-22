// A scheduled run: a box step run with no job and no agent. It is claimed in the database first — one for each claim's name,
// and none while one of the same schedule has not ended —, then run by its `scheduled-run` saga (saga.ts) on whichever host
// holds it, in a new need box of a template, with its files and, after a person's grant, its vault secrets. A run whose need
// box started on a hopper that stopped is never run again: it ends `interrupted`. Shared by the step schedules (issue #2716,
// service.ts) and the index refreshes (issue #3456, index-refresh.ts), which say what each run runs.
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ScheduledRun, ScheduledRunOutcome, StepScheduleRepository } from '../domain/step-schedules.ts';
import type { NewEvent } from '../domain/types.ts';
import type { TemplateView } from '../domain/vault.ts';
import { needEnv, type NeedBox, type NeedBoxResult } from '../sandbox/need-box.ts';
import { STEP_INTERRUPTED } from '../sandbox/need-steps.ts';
import { maskSecrets } from '../windows-steps/service.ts';
import { keptLog, withLostLog } from '../windows-steps/step-log.ts';

/** How long a claimed run may wait for its saga before it is taken for one a stopped hopper left. */
const BEGIN_GRACE_MS = 60_000;
export const NO_SANDBOX = 'this hopper runs no sandbox: it is given no container runtime (docs/deploy.md "Sandboxes the hopper starts")';

/** What the runs need of the hopper: the same for each kind of schedule. */
export interface ScheduledRunsOptions {
  repo: StepScheduleRepository;
  /** A vault secret's value for the run in need box `host` of `template` (the vault's step delivery, after the schedule's grant here). */
  secret?(ask: { name: string; schedule: string; host: string; template: string }): Promise<{ value: string } | { refused: string }>;
  /** Runs the need box (the sandbox module's `needStep`); absent: this hopper runs no sandbox. */
  run?: (box: Omit<NeedBox, 'userId' | 'instanceId' | 'network'>, io: { log(chunk: string): void; signal: AbortSignal }, run: { jobId: string; step: string; template: string }) => Promise<NeedBoxResult>;
  /** Whether the sandbox runs ledger holds a run of it: its need box started once. */
  ran(run: string): boolean;
  /** The `scheduled-run` saga of a run, begun once; and its abort. Absent: no run starts. */
  sagas?: { begin(run: string): string; abort(saga: string, reason: string): boolean };
  /** Where each run's own directory goes on this machine (scratch). */
  dir: string;
  record(event: NewEvent): void;
  log(line: string): void;
  now?: () => Date;
  newId?: () => string;
}

/** What one run runs, as its schedule says it now. */
export interface RunPlan {
  template: TemplateView;
  /** The vault secrets it gets, by name: a person granted them to the schedule. */
  secrets: string[];
  command: string;
  timeoutSeconds: number;
  /** Writes the run's files as `inputs.tar` in `dir`; the commit they are of, or why not. */
  files(dir: string, signal: AbortSignal): Promise<{ commit: string } | { problem: string }>;
  started(commit: string, secrets: string[]): NewEvent;
}

export interface RunEnd { exit: number; seconds: number; problem?: string }

export interface ScheduledRuns {
  /** Claims a run and begins its saga; undefined: a run of that name is there, one has not ended, or this hopper runs none. */
  claim(r: Pick<ScheduledRun, 'schedule' | 'due' | 'trigger' | 'by' | 'commit'> & { template: string }): ScheduledRun | undefined;
  /** Ends the claims of `mine` that no saga took: a hopper stopped between the two. */
  endLost(mine: (schedule: string) => boolean): void;
  /** The saga's `run` step: runs it once, on any host. */
  execute(run: string, signal: AbortSignal): Promise<void>;
  /** Its compensation: a run not ended ends failed. */
  cancel(run: string, reason: string): Promise<void>;
}

export function createScheduledRuns(o: ScheduledRunsOptions, of: {
  plan(run: ScheduledRun): RunPlan | { problem: string };
  ended(run: ScheduledRun, outcome: ScheduledRunOutcome, end: RunEnd): NewEvent;
}): ScheduledRuns {
  const now = o.now ?? (() => new Date());
  const newId = o.newId ?? (() => randomUUID());

  /** Ends the run, once, and records it. */
  const finish = (r: ScheduledRun, exit: number, problem: string | undefined, seconds: number, interrupted = false): void => {
    const outcome = interrupted ? 'interrupted' : exit === 0 && problem === undefined ? 'succeeded' : 'failed';
    const why = problem === undefined ? {} : { problem };
    if (o.repo.end(r.id, { endedAt: now().toISOString(), outcome, exit, ...why })) o.record(of.ended(r, outcome, { exit, seconds, ...why }));
  };

  return {
    claim({ template, ...r }) {
      if (!o.sagas) return undefined;
      const id = newId();
      const run: ScheduledRun = { id, ...r, box: `hopper-need-${template}-${id.slice(0, 8)}`, startedAt: now().toISOString() };
      if (!o.repo.claim(run)) return undefined;
      const saga = o.sagas.begin(id);
      o.repo.sagaIs(id, saga);
      return { ...run, saga };
    },
    endLost(mine) {
      for (const r of o.repo.open()) {
        if (mine(r.schedule) && r.saga === undefined && now().getTime() - Date.parse(r.startedAt) > BEGIN_GRACE_MS) finish(r, 125, 'the hopper stopped before the run began; it is not run again', 0, true);
      }
    },
    async execute(id, signal) {
      const r = o.repo.run(id);
      if (!r || r.endedAt !== undefined) return;
      const startedAt = now().getTime();
      const seconds = () => Math.round((now().getTime() - startedAt) / 1000);
      // Its need box started on a hopper that stopped: never a second time.
      if (o.ran(id)) { finish(r, 125, STEP_INTERRUPTED, 0, true); return; }
      const p = of.plan(r);
      if ('problem' in p) { finish(r, 125, p.problem, 0); return; }
      if (!o.run) { finish(r, 125, NO_SANDBOX, 0); return; }
      const t = p.template, dir = join(o.dir, id), secrets: Record<string, string> = {};
      let exit: number, problem: string | undefined;
      let masked: ReturnType<typeof maskSecrets> | undefined, lost: () => ReturnType<ReturnType<typeof keptLog>['lost']> = () => undefined;
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const files = await p.files(dir, signal);
        if ('problem' in files) { if (!signal.aborted) finish(r, 125, files.problem, seconds()); return; }
        // Read now, for this run only: no secret is kept in the database.
        for (const name of p.secrets) {
          const v = o.secret ? await o.secret({ name, schedule: r.schedule, host: r.box, template: t.name }) : { refused: 'the hopper gives no vault secret to a step here' };
          if ('refused' in v) { finish(r, 125, `${name}: ${v.refused}`, seconds()); return; }
          secrets[name] = v.value;
        }
        const kept = keptLog((chunk) => o.repo.appendLog(id, chunk), (why) => o.log(`hopper: the output of scheduled run ${id} is not kept from here: ${why}`));
        lost = kept.lost;
        masked = maskSecrets(Object.values(secrets), kept.write);
        o.record(p.started(files.commit, p.secrets));
        const template = { image: t.image, ...(t.tools ? { tools: t.tools } : {}), ...(t.egress?.length ? { egress: t.egress } : {}), ...(t.readOnly ? { readOnly: true } : {}), ...(t.limits ? { limits: t.limits } : {}) };
        const out = await o.run({
          name: r.box, template, env: needEnv({ command: p.command, outputs: [], credentials: [] }), timeoutMs: p.timeoutSeconds * 1000, dir,
          files: { inputs: join(dir, 'inputs.tar'), ...(p.secrets.length ? { secrets } : {}) },
        }, { log: masked.write, signal }, { jobId: ledgerName(r.schedule), step: id, template: t.name });
        exit = out.exit;
        problem = out.stopped === 'timed-out' || /timed out|did not end/.test(out.problem ?? '') ? `timed out after ${p.timeoutSeconds} s` : out.problem;
      } catch (e) {
        o.log(`hopper: scheduled run ${id} of ${r.schedule} in ${r.box}: ${(e as Error).message}`);
        exit = 125; problem = (e as Error).message;
      } finally {
        masked?.end();
        for (const k of Object.keys(secrets)) delete secrets[k];
        rmSync(dir, { recursive: true, force: true });
      }
      // Its saga aborted, or its hopper stopping: the compensation ends it, or the next host's try does.
      if (signal.aborted) return;
      finish(r, exit, withLostLog({ ...(problem === undefined ? {} : { problem }) }, lost()).problem, seconds());
    },
    async cancel(id, reason) {
      const r = o.repo.run(id);
      if (r) finish(r, 125, `cancelled: ${reason}`, 0);
    },
  };
}

/** The run's name in the sandbox runs ledger and the trace, where a job's id is. */
const ledgerName = (schedule: string): string => `schedule:${schedule}`;
