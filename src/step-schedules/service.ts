// One user's step schedules (issue #2716, design.md "Step schedules"): a person saves a schedule — a template, a folder and
// a script of a repository, a daily time in UTC and a timeout —, and the hopper runs that script as a box step at each due
// time, with no job and no agent: in a new need box of the template (the sandbox module's `needStep`, which writes the
// sandbox runs ledger), the folder read at the repository's default branch with the user's own GitHub connection and put
// in the box's work directory at its path, the template's vault secrets copied in once a person granted the schedule the
// vault. A template whose profiles the vault mints takes no schedule: no credential is minted for one (not built).
//
// Each run is claimed and run as `runs.ts` says: once for each due time, one at a time, never again after a stop. A due time
// a stopped hopper missed is run once when it starts; older ones are not. A run that fails, or that the hopper could not
// start, is `step_schedule.run_failed`, which the notifiers send, and Needs you lists its schedule until a run succeeds.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isIndexRefreshKey } from '../domain/index-refresh.ts';
import { templateWait } from '../domain/sandboxes-before-start.ts';
import {
  changesWhatRuns, dueNow, failedSchedules, nextDue, SCHEDULED_RUNS_KEPT, stepScheduleProblem,
  type ScheduledRun, type ScheduledRunTrigger, type StepSchedule, type StepScheduleFields, type StepScheduleRunsView, type StepSchedulesView, type StepScheduleView,
} from '../domain/step-schedules.ts';
import { isSharedSecret, type TemplateView } from '../domain/vault.ts';
import { filesTar } from '../sandbox/socket-http.ts';
import { boxNeeds } from '../sandbox/need-steps.ts';
import type { ScheduleFolder } from './github.ts';
import { createScheduledRuns, NO_SANDBOX, type RunPlan, type ScheduledRunsOptions } from './runs.ts';

/** How often the schedules are looked at. */
export const SCHEDULE_TICK_MS = 30_000;
/** Why a template with minted credentials takes no schedule. */
export const NO_MINT_ON_SCHEDULE = 'a scheduled run gets no minted credential: its template must hold no AWS role, cluster or namespace the vault mints (not built)';

export interface StepSchedulesOptions extends ScheduledRunsOptions {
  userId: string;
  /** The user's templates now, as the vault shows them. */
  templates(): TemplateView[];
  /** The folder of a repository at its default branch, read with the user's own connection: the account of the repository. */
  files(repo: string, path: string): Promise<ScheduleFolder>;
  tickMs?: number;
}

export type ScheduleNo = { status: number; no: string };

export interface StepSchedules {
  view(): StepSchedulesView;
  /** One schedule's runs, newest first, with their output; undefined: no such schedule. */
  runs(name: string): StepScheduleRunsView | undefined;
  save(fields: StepScheduleFields, by: string): { schedule: StepScheduleView } | ScheduleNo;
  remove(name: string, by: string): true | ScheduleNo;
  /** A person's vault grant to the schedule (Access decides before, at the route). */
  grant(name: string, by: string): { schedule: StepScheduleView } | ScheduleNo;
  revoke(name: string, by: string): { schedule: StepScheduleView } | ScheduleNo;
  /** Runs it now, once: refused while a run of it has not ended. */
  runNow(name: string, by: string): { run: ScheduledRun } | ScheduleNo;
  /** Claims each due run and begins its saga; ends a claim no saga took. */
  tick(): void;
  /** The saga's `run` step: runs it once, on any host. */
  execute(run: string, signal: AbortSignal): Promise<void>;
  /** The compensation of `run`: a run not ended ends failed. */
  cancel(run: string, reason: string): Promise<void>;
  start(): void;
  stop(): void;
}

/** The template a schedule's run is made of, or why it cannot run now. */
function runnable(t: TemplateView | undefined, s: StepSchedule): { secrets: string[] } | { problem: string } {
  if (!t) return { problem: `template ${s.template} is not there any more` };
  if (boxNeeds(t, undefined).length > 0) return { problem: NO_MINT_ON_SCHEDULE };
  const waits = templateWait(t, `schedule:${s.name}`);
  if (waits) return { problem: `template ${t.name} is not ready now: ${waits}` };
  // Its vault secrets: those the template gives a box step, but a shared secret and the agent credential (issue #1875).
  const secrets = t.gives.filter((n) => !isSharedSecret(n) && n !== t.agentCredential);
  if (secrets.length > 0 && !s.grant) return { problem: `schedule ${s.name} has no vault grant, and template ${t.name} gives ${secrets.join(', ')}: a person grants it with hopper schedule grant ${s.name}` };
  return { secrets };
}

export function createStepSchedules(o: StepSchedulesOptions): StepSchedules {
  const now = o.now ?? (() => new Date());
  let timer: ReturnType<typeof setInterval> | undefined;

  const viewOf = (s: StepSchedule, last?: ScheduledRun): StepScheduleView => ({ ...s, nextDue: nextDue(s.daily, now()).toISOString(), ...(last ? { lastRun: last } : {}) });
  const view = (): StepSchedulesView => {
    const newest = o.repo.newest();
    const schedules = o.repo.list().map((s) => viewOf(s, newest.get(s.name)));
    return { schedules, failed: failedSchedules(schedules) };
  };
  const missing = (name: string): ScheduleNo => ({ status: 404, no: `no step schedule ${name}` });

  /** What a run runs: the script of its schedule's folder, as the schedule is now. */
  const plan = (r: ScheduledRun): RunPlan | { problem: string } => {
    const s = o.repo.get(r.schedule);
    if (!s) return { problem: `the schedule ${r.schedule} was removed` };
    if (!o.run) return { problem: NO_SANDBOX };
    const template = o.templates().find((x) => x.name === s.template);
    const ok = runnable(template, s);
    if ('problem' in ok) return ok;
    return {
      template: template!, secrets: ok.secrets, command: `sh ./${s.script}`, timeoutSeconds: s.timeoutSeconds,
      async files(dir) {
        let folder: ScheduleFolder;
        try { folder = await o.files(s.repo, s.input); } catch (e) { folder = { problem: (e as Error).message }; }
        if ('problem' in folder) return { problem: `the step's files: ${folder.problem}` };
        if (!folder.files.some((f) => f.path === s.script)) return { problem: `no script ${s.script} in ${s.repo} at its default branch` };
        writeFileSync(join(dir, 'inputs.tar'), filesTar(folder.files.map((f) => ({ name: f.path, data: f.data, mode: f.executable ? 0o755 : 0o644 }))), { mode: 0o600 });
        return { commit: folder.commit };
      },
      started: (commit, secrets) => ({ type: 'step_schedule.run_started', data: { schedule: s.name, run: r.id, due: r.due, trigger: r.trigger, box: r.box, template: s.template, repo: s.repo, commit, script: s.script, ...(secrets.length ? { secrets } : {}) } }),
    };
  };
  const runs = createScheduledRuns(o, {
    plan,
    ended: (r, outcome, end) => {
      const data = { schedule: r.schedule, run: r.id, ...end };
      return outcome === 'succeeded' ? { type: 'step_schedule.run_finished', data } : { type: 'step_schedule.run_failed', data: { ...data, outcome } };
    },
  });
  const claim = (s: StepSchedule, due: string, trigger: ScheduledRunTrigger, by?: string): ScheduledRun | undefined =>
    runs.claim({ schedule: s.name, due, trigger, ...(by ? { by } : {}), template: s.template });

  const tick = (): void => {
    const at = now();
    const newest = o.repo.newest();
    // An index refresh's runs are its own (issue #3456, index-refresh.ts).
    runs.endLost((schedule) => !isIndexRefreshKey(schedule));
    for (const s of o.repo.list()) {
      const due = dueNow(s, at);
      const last = newest.get(s.name);
      if (due === undefined || (last && (last.endedAt === undefined || (last.trigger === 'due' && last.due >= due)))) continue;
      claim(s, due, 'due');
    }
    o.repo.sweep(SCHEDULED_RUNS_KEPT);
  };

  return {
    view,
    runs(name) {
      const s = o.repo.get(name);
      if (!s) return undefined;
      const runs = o.repo.runs(name, SCHEDULED_RUNS_KEPT);
      return { schedule: viewOf(s, runs[0]), runs: runs.map((r) => ({ ...r, log: o.repo.log(r.id) })) };
    },
    save(fields, by) {
      const f = { ...fields, input: fields.input.replace(/\/+$/, '') };
      const problem = stepScheduleProblem(f);
      if (problem) return { status: 400, no: problem };
      const t = o.templates().find((x) => x.name === f.template);
      if (!t) return { status: 409, no: `no template ${f.template}: save the template first (hopper template save)` };
      if (boxNeeds(t, undefined).length > 0) return { status: 409, no: NO_MINT_ON_SCHEDULE };
      const was = o.repo.get(f.name);
      // A save that changes what it runs takes its vault grant back: a person grants what it runs now.
      const keep = was?.grant && !changesWhatRuns(was, f) ? { grant: was.grant } : {};
      const s: StepSchedule = { ...f, savedBy: by, savedAt: now().toISOString(), ...keep };
      o.repo.put(s);
      o.record({ type: 'step_schedule.saved', data: { ...f, by, granted: s.grant !== undefined } });
      return { schedule: viewOf(s, o.repo.newest().get(s.name)) };
    },
    remove(name, by) {
      const open = o.repo.open().find((r) => r.schedule === name);
      if (open) return { status: 409, no: `a run of ${name} has not ended: remove it after the run ends` };
      if (!o.repo.remove(name)) return missing(name);
      o.record({ type: 'step_schedule.removed', data: { name, by } });
      return true;
    },
    grant(name, by) {
      const s = o.repo.get(name);
      if (!s) return missing(name);
      const g: StepSchedule = { ...s, grant: { by, at: now().toISOString() } };
      o.repo.put(g);
      o.record({ type: 'step_schedule.granted', data: { name, by, template: s.template } });
      return { schedule: viewOf(g, o.repo.newest().get(name)) };
    },
    revoke(name, by) {
      const s = o.repo.get(name);
      if (!s) return missing(name);
      if (!s.grant) return { status: 409, no: `schedule ${name} has no vault grant` };
      const { grant: _gone, ...rest } = s;
      o.repo.put(rest);
      o.record({ type: 'step_schedule.revoked', data: { name, by } });
      return { schedule: viewOf(rest, o.repo.newest().get(name)) };
    },
    runNow(name, by) {
      const s = o.repo.get(name);
      if (!s) return missing(name);
      if (!o.run || !o.sagas) return { status: 503, no: NO_SANDBOX };
      const run = claim(s, now().toISOString(), 'now', by);
      return run ? { run } : { status: 409, no: `a run of ${name} has not ended: it runs one at a time` };
    },
    tick,
    execute: runs.execute,
    cancel: runs.cancel,
    start() {
      if (timer) return;
      timer = setInterval(() => {
        try { tick(); } catch (e) { o.log(`hopper: the step schedules were not looked at: ${(e as Error).message}`); }
      }, o.tickMs ?? SCHEDULE_TICK_MS);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
