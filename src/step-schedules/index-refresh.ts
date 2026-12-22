// One user's index refreshes (issue #3456 part 4, design.md "Shared tools attached to jobs"): each names an MCP server that
// answers from a shared index, and a repository. Each minute the hopper asks for the newest commit of the repository's
// landing branch, whatever put it there: a merge, a batch run or a push. A commit not run yet is claimed once in the
// database and run by the `scheduled-run` saga (runs.ts, saga.ts): the refresh command on a fresh checkout of that commit,
// in a new need box of the refresh's template, with the vault secrets its variables name once a person granted them. They
// are the writer's; a job never gets them. A run that fails is recorded and shown, and fails no job.
import { join } from 'node:path';
import {
  changesRefresh, indexedOf, indexRefreshFields, indexRefreshKey, indexRefreshProblem, isIndexRefreshKey, refreshCommand, refreshDue, refreshSecrets,
  type IndexRefresh, type IndexRefreshFields, type IndexRefreshPatch, type IndexRefreshRunsView, type IndexRefreshView,
} from '../domain/index-refresh.ts';
import type { McpRegistrySettings } from '../domain/mcp-registry.ts';
import { templateWait } from '../domain/sandboxes-before-start.ts';
import { SCHEDULED_RUNS_KEPT, type ScheduledRun } from '../domain/step-schedules.ts';
import { isSharedSecret, type TemplateView } from '../domain/vault.ts';
import type { GitRemote } from '../git-mirror/mirrors.ts';
import type { LandingCheckouts } from '../git-mirror/landing-checkout.ts';
import { boxNeeds } from '../sandbox/need-steps.ts';
import { createScheduledRuns, NO_SANDBOX, type RunPlan, type ScheduledRunsOptions } from './runs.ts';
import { NO_MINT_ON_SCHEDULE, type ScheduleNo } from './service.ts';

/** How often the landing branches are looked at. */
export const REFRESH_TICK_MS = 60_000;

export interface IndexRefreshesOptions extends ScheduledRunsOptions {
  settings: { getMcpRegistry(): McpRegistrySettings; getIndexRefreshes(): IndexRefresh[]; setIndexRefreshes(r: readonly IndexRefresh[]): void };
  tx<T>(run: () => T): T;
  templates(): TemplateView[];
  /** The remote of a repository, with the user's own connection: the account of the repository; or why there is none. */
  remote(repo: string): (() => Promise<GitRemote>) | { problem: string };
  /** The repository's landing branch; undefined: its default branch. */
  landingBranch(repo: string): string | undefined;
  checkouts: LandingCheckouts;
}

export interface IndexRefreshes {
  view(): IndexRefreshView[];
  runs(server: string, repo: string): IndexRefreshRunsView | undefined;
  save(patch: IndexRefreshPatch, by: string): { refresh: IndexRefreshView } | ScheduleNo;
  remove(server: string, repo: string, by: string): true | ScheduleNo;
  /** A person's vault grant (Access decides before, at the route); and its end. */
  grant(server: string, repo: string, by: string): { refresh: IndexRefreshView } | ScheduleNo;
  revoke(server: string, repo: string, by: string): { refresh: IndexRefreshView } | ScheduleNo;
  /** Runs it now on the landing branch's newest commit, also one it ran before. */
  runNow(server: string, repo: string, by: string): Promise<{ run: ScheduledRun } | ScheduleNo>;
  /** The refreshes that are on and whose newest run did not succeed. */
  failed(): IndexRefreshView[];
  tick(): Promise<void>;
  execute(run: string, signal: AbortSignal): Promise<void>;
  cancel(run: string, reason: string): Promise<void>;
  start(): void;
  stop(): void;
}

export function createIndexRefreshes(o: IndexRefreshesOptions): IndexRefreshes {
  const now = o.now ?? (() => new Date());
  const landing = new Map<string, NonNullable<IndexRefreshView['landing']>>();
  let timer: ReturnType<typeof setInterval> | undefined, looking: Promise<void> | undefined;
  const keyOf = (r: Pick<IndexRefreshFields, 'server' | 'repo'>): string => indexRefreshKey(r.server, r.repo);
  const all = (): IndexRefresh[] => o.settings.getIndexRefreshes();
  const byKey = (key: string): IndexRefresh | undefined => all().find((r) => keyOf(r) === key);
  const missing = (server: string, repo: string): ScheduleNo => ({ status: 404, no: `no index refresh of ${server} for ${repo}` });
  const where = (r: IndexRefresh) => ({ server: r.server, repo: r.repo });

  /** Why no run of it can start now, or the template and the secrets it runs with. */
  function ready(r: IndexRefresh, templates: readonly TemplateView[]): { template: TemplateView; secrets: string[] } | { problem: string } {
    if (!Object.hasOwn(o.settings.getMcpRegistry().servers, r.server)) return { problem: `the MCP registry has no server ${r.server}` };
    if (!o.run || !o.sagas) return { problem: NO_SANDBOX };
    const template = templates.find((t) => t.name === r.template);
    if (!template) return { problem: `there is no template ${r.template}` };
    if (boxNeeds(template, undefined).length > 0) return { problem: NO_MINT_ON_SCHEDULE };
    const waits = templateWait(template, keyOf(r)), secrets = refreshSecrets(r.env);
    if (waits) return { problem: `template ${template.name} is not ready now: ${waits}` };
    const not = secrets.filter((n) => isSharedSecret(n) || !template.gives.includes(n));
    if (not.length > 0) return { problem: `template ${template.name} does not give ${not.join(', ')}` };
    if (secrets.length > 0 && !r.grant) return { problem: `it has no vault grant for ${secrets.join(', ')}: a person grants it with hopper mcp refresh grant ${r.server} ${r.repo}` };
    return { template, secrets };
  }

  function viewOf(r: IndexRefresh, templates: readonly TemplateView[]): IndexRefreshView {
    const runs = o.repo.runs(keyOf(r)), ok = ready(r, templates), at = landing.get(keyOf(r)), indexed = indexedOf(runs);
    return {
      ...r, ...('problem' in ok ? { waits: ok.problem } : {}), ...(at ? { landing: at } : {}), ...(indexed ? { indexed } : {}),
      stale: at !== undefined && 'commit' in at && at.commit !== indexed?.commit, ...(runs[0] ? { lastRun: runs[0] } : {}),
    };
  }
  const view = (): IndexRefreshView[] => {
    const list = all();
    if (list.length === 0) return [];
    const templates = o.templates();
    return list.map((r) => viewOf(r, templates)).sort((a, b) => a.server.localeCompare(b.server) || a.repo.localeCompare(b.repo));
  };

  /** The landing branch's newest commit now, kept for the view. */
  async function look(repo: string): Promise<{ commit: string } | { problem: string }> {
    const remote = o.remote(repo);
    return 'problem' in remote ? remote : o.checkouts.tip(repo, remote, o.landingBranch(repo));
  }
  const saw = (r: IndexRefresh, tip: { commit: string } | { problem: string }): void => { landing.set(keyOf(r), { ...tip, at: now().toISOString() }); };

  const runs = createScheduledRuns(o, {
    plan(run): RunPlan | { problem: string } {
      const r = byKey(run.schedule);
      if (!r || run.commit === undefined) return { problem: 'the index refresh was removed' };
      const ok = ready(r, o.templates()), commit = run.commit;
      if ('problem' in ok) return ok;
      return {
        ...ok, command: refreshCommand(r), timeoutSeconds: r.timeoutSeconds,
        async files(dir, signal) {
          const remote = o.remote(r.repo);
          const no = 'problem' in remote ? remote : await o.checkouts.tar(r.repo, remote, commit, dir, join(dir, 'inputs.tar'), signal);
          return no ? { problem: `the checkout of ${r.repo}: ${no.problem}` } : { commit };
        },
        started: (_commit, secrets) => ({ type: 'index_refresh.run_started', data: { ...where(r), run: run.id, commit, trigger: run.trigger, box: run.box, template: r.template, ...(secrets.length ? { secrets } : {}) } }),
      };
    },
    ended(run, outcome, end) {
      const [, server = '', repo = ''] = run.schedule.split(':');
      const data = { server, repo, run: run.id, commit: run.commit ?? '', ...end };
      return outcome === 'succeeded' ? { type: 'index_refresh.run_finished', data } : { type: 'index_refresh.run_failed', data: { ...data, outcome } };
    },
  });
  const claim = (r: IndexRefresh, commit: string, due: string, by?: string): ScheduledRun | undefined =>
    runs.claim({ schedule: keyOf(r), due, commit, template: r.template, trigger: by === undefined ? 'due' : 'now', ...(by === undefined ? {} : { by }) });

  async function lookAll(): Promise<void> {
    runs.endLost(isIndexRefreshKey);
    const on = all().filter((r) => r.on), repos = [...new Set(on.map((r) => r.repo))];
    if (on.length === 0) return;
    const tips = new Map(await Promise.all(repos.map(async (repo) => [repo, await look(repo)] as const)));
    const templates = o.templates();
    for (const { server, repo } of on) {
      // As it is now: a person may have changed or removed it meanwhile.
      const r = byKey(indexRefreshKey(server, repo)), tip = tips.get(repo)!;
      if (!r?.on) continue;
      saw(r, tip);
      if ('problem' in tip || 'problem' in ready(r, templates)) continue;
      const due = refreshDue(tip.commit, o.repo.runs(keyOf(r)));
      if (due !== undefined) claim(r, tip.commit, due);
    }
  }
  const tick = (): Promise<void> => looking ??= lookAll().finally(() => { looking = undefined; });

  /** Puts `r` in the place of the refresh it is, or takes it out, and records why, together. */
  const keep = (key: string, r: IndexRefresh | undefined, event: Parameters<IndexRefreshesOptions['record']>[0]): void => o.tx(() => {
    o.settings.setIndexRefreshes([...all().filter((x) => keyOf(x) !== key), ...(r ? [r] : [])]);
    o.record(event);
  });

  return {
    view, tick,
    runs(server, repo) {
      const r = byKey(indexRefreshKey(server, repo));
      return r && { refresh: viewOf(r, o.templates()), runs: o.repo.runs(keyOf(r), SCHEDULED_RUNS_KEPT).map((x) => ({ ...x, log: o.repo.log(x.id) })) };
    },
    save(patch, by) {
      const servers = o.settings.getMcpRegistry().servers, server = Object.hasOwn(servers, patch.server) ? servers[patch.server] : undefined;
      if (!server) return { status: 404, no: `the MCP registry has no server ${patch.server}` };
      const key = indexRefreshKey(patch.server, patch.repo), was = byKey(key), f = indexRefreshFields(patch, was, server);
      const problem = indexRefreshProblem(f);
      if (problem) return { status: 400, no: problem };
      // A save that changes what runs takes its vault grant back: a person grants what runs now.
      const r: IndexRefresh = { ...f, savedBy: by, savedAt: now().toISOString(), ...(was?.grant && !changesRefresh(was, f) ? { grant: was.grant } : {}) };
      keep(key, r, { type: 'index_refresh.saved', data: { ...where(r), on: r.on, template: r.template, by, granted: r.grant !== undefined } });
      return { refresh: viewOf(r, o.templates()) };
    },
    remove(server, repo, by) {
      const key = indexRefreshKey(server, repo), r = byKey(key);
      if (!r) return missing(server, repo);
      if (o.repo.open().some((x) => x.schedule === key)) return { status: 409, no: `a refresh of ${server} for ${repo} runs now: remove it after the run ends` };
      keep(key, undefined, { type: 'index_refresh.removed', data: { ...where(r), by } });
      o.repo.remove(key);
      landing.delete(key);
      return true;
    },
    grant(server, repo, by) {
      const key = indexRefreshKey(server, repo), was = byKey(key);
      if (!was) return missing(server, repo);
      const secrets = refreshSecrets(was.env);
      if (secrets.length === 0) return { status: 409, no: `the refresh of ${server} for ${repo} names no vault secret: it needs no grant` };
      const r: IndexRefresh = { ...was, grant: { by, at: now().toISOString() } };
      keep(key, r, { type: 'index_refresh.granted', data: { ...where(r), template: r.template, secrets, by } });
      return { refresh: viewOf(r, o.templates()) };
    },
    revoke(server, repo, by) {
      const key = indexRefreshKey(server, repo), was = byKey(key);
      if (!was) return missing(server, repo);
      if (!was.grant) return { status: 409, no: `the refresh of ${server} for ${repo} has no vault grant` };
      const { grant: _gone, ...r } = was;
      keep(key, r, { type: 'index_refresh.revoked', data: { ...where(r), by } });
      return { refresh: viewOf(r, o.templates()) };
    },
    async runNow(server, repo, by) {
      const r = byKey(indexRefreshKey(server, repo));
      if (!r) return missing(server, repo);
      const ok = ready(r, o.templates());
      if ('problem' in ok) return { status: ok.problem === NO_SANDBOX ? 503 : 409, no: ok.problem };
      const tip = await look(r.repo);
      saw(r, tip);
      if ('problem' in tip) return { status: 502, no: `the landing branch of ${r.repo} cannot be read: ${tip.problem}` };
      const run = claim(r, tip.commit, now().toISOString(), by);
      return run ? { run } : { status: 409, no: `a refresh of ${server} for ${repo} runs now: it runs one at a time` };
    },
    failed: () => view().filter((r) => r.on && r.lastRun?.outcome !== undefined && r.lastRun.outcome !== 'succeeded'),
    execute: runs.execute,
    cancel: runs.cancel,
    start() {
      if (timer) return;
      const go = () => { tick().catch((e: unknown) => o.log(`hopper: the index refreshes were not looked at: ${(e as Error).message}`)); };
      timer = setInterval(go, REFRESH_TICK_MS);
      timer.unref();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
  };
}
