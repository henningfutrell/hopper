// The red items read from a part's state now (issue #3341, design.md "The health list"): a job source whose last sync
// failed, the GitHub writes of intake that failed, a plugin that did not load, an unhealthy lane, a component watcher's
// failed check or its drift, and the open problems and hand-offs of the Failures page. Each is red while the part's state
// says so, and leaves the list when it no longer does. `now`: when the state was read, its last seen time where the
// state keeps none. Pure.
import type { ComponentWatcherView } from '../domain/drift.ts';
import { CLEANUP_LEDGER, cleanupSeverityOf } from '../domain/drift-cleanup.ts';
import type { Handoff, Problem } from '../domain/failures.ts';
import type { UnhealthyLane } from '../domain/machines.ts';
import type { IndexRefreshView } from '../domain/index-refresh.ts';
import type { McpCheck } from '../domain/mcp-health.ts';
import { severityOf, type RedItem, type RedSettings } from '../domain/red.ts';
import type { SourceStatus } from '../domain/sources.ts';
import { normalise } from '../failures/signature.ts';
import { redIdOf } from './history.ts';

type S = Pick<RedSettings, 'criticalAt'>;

/** A failed GitHub write of intake, as a GitHub source's status lists it (`detail.outboxFailed`). */
interface OutboxFailed { key?: unknown; repo?: unknown; act?: unknown; error?: unknown; attempts?: unknown }

/** The sources whose last sync failed, and the GitHub writes of each that failed, grouped by act and error. */
export function sourceItems(sources: readonly SourceStatus[], s: S, now: string): RedItem[] {
  return sources.flatMap((src): RedItem[] => {
    const seen = src.lastSyncAt ?? now;
    const sync: RedItem[] = src.state === 'error' ? [{
      id: redIdOf('source-sync', src.name, 'sync'), source: 'source-sync', subsystem: src.name, severity: severityOf(1, s), what: `The job source ${src.name} does not sync`,
      firstSeen: seen, lastSeen: seen, count: 1, related: {}, cause: src.lastError ?? 'The source could not be built.',
      fix: { text: 'Open Sources and read the source\'s error. Check its settings and the account it reads with; the next sync that works clears this item.', setting: '#sources' },
    }] : [];
    const rows = Array.isArray(src.detail.outboxFailed) ? src.detail.outboxFailed as OutboxFailed[] : [];
    const groups = new Map<string, OutboxFailed[]>();
    for (const r of rows) {
      const k = `${String(r.act)}:${normalise(String(r.error ?? '')).slice(0, 120)}`;
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    const outbox = [...groups].map(([k, rs]): RedItem => {
      const r = rs[0]!;
      return {
        id: redIdOf('outbox', src.name, k), source: 'outbox', subsystem: src.name, severity: severityOf(rs.length, s), what: `GitHub writes of intake failed (${String(r.act)})`,
        firstSeen: seen, lastSeen: seen, count: rs.length, related: typeof r.repo === 'string' ? { repo: r.repo } : {}, cause: String(r.error ?? 'no error text'),
        fix: { text: 'Open Intake, check that the account can write to the repository, then press Retry on the card. The hopper sends the write again.', setting: '#intake' },
      };
    });
    return [...sync, ...outbox];
  });
}

/** The plugins that did not load: one item each. */
export function pluginItems(errors: readonly { path: string; error: string }[], s: S, now: string): RedItem[] {
  return errors.map((e) => ({
    id: redIdOf('plugin', e.path, 'load'), source: 'plugin', subsystem: `plugin:${e.path}`, severity: severityOf(1, s, true), what: 'A plugin did not load',
    firstSeen: now, lastSeen: now, count: 1, related: {}, cause: e.error,
    fix: { text: `Fix or remove the plugin at ${e.path}, then rescan the plugins. Until then its part does not run.`, setting: '#plugins' },
  }));
}

/** The unhealthy lanes: one item each, critical, as no new job goes to the lane. */
export function laneItems(lanes: readonly UnhealthyLane[], s: S, now: string): RedItem[] {
  return lanes.map((l) => ({
    id: redIdOf('lane', l.laneId, 'start'), source: 'lane', subsystem: l.laneId, severity: severityOf(l.failures, s, true), what: `The lane ${l.laneId} is unhealthy`,
    firstSeen: l.since, lastSeen: now, count: l.failures, related: {}, cause: `Its last ${l.failures} starts failed the same way: ${l.error}`,
    fix: { text: `Open Machines and check the machine of the lane: its agent CLI, its sign-in and its disk. The hopper tries the lane again after ${l.until}; a start that gets under way clears this item.`, setting: '#machines' },
  }));
}

/** The fix of a cleanup drift (issue #3418): each item is an ended job, which a person can mark cleaned up. */
const CLEANUP_FIX = {
  text: 'Read the jobs on Settings → Component watchers. When the things of a job are gone, or you removed them by hand, mark its cleanup done with the command: it closes the job\'s failed cleanup entries.',
  command: 'hopper job cleaned-up <job id>', setting: '#settings/component-watchers',
};

/**
 * A component watcher whose check failed, and each kind of drift it found. A cleanup drift's severity grows with the age of
 * its oldest job (issue #3418), not with its count.
 */
export function watcherStateItems(watchers: readonly ComponentWatcherView[], s: S, now: string): RedItem[] {
  return watchers.flatMap((w): RedItem[] => [
    ...(w.error ? [{
      id: redIdOf('component-watcher', w.name, 'check'), source: 'component-watcher' as const, subsystem: w.name, severity: severityOf(1, s), what: `The component watcher ${w.name} cannot check`,
      firstSeen: w.checkedAt ?? now, lastSeen: now, count: 1, related: {}, cause: w.error,
      fix: { text: `Check that the hopper can read ${w.component} and ${w.truth}: the next check that works clears this item.`, setting: '#settings/component-watchers' },
    }] : []),
    ...w.drifts.filter((d) => d.items > 0).map((d): RedItem => ({
      id: redIdOf('component-watcher', w.name, `drift:${d.kind}`), source: 'component-watcher', subsystem: w.name, severity: w.name === CLEANUP_LEDGER ? cleanupSeverityOf(d.list, Date.parse(now)) : severityOf(d.items, s), what: `${w.component} drifted from ${w.truth} (${d.kind})`,
      firstSeen: d.since, lastSeen: now, count: d.items, related: d.issue ? { url: d.issue.url } : {}, cause: `${d.items} items of ${w.component} differ from ${w.truth}.`,
      fix: w.name === CLEANUP_LEDGER ? CLEANUP_FIX : { text: 'Read the drift on Settings → Component watchers. The watcher clears it when the two agree again.', setting: '#settings/component-watchers' },
    })),
  ]);
}

/** The open problems and hand-offs of the Failures page: each one item that links to its card there; not a copy of it. */
export function failureItems(problems: readonly Problem[], handoffs: readonly Handoff[], s: S): RedItem[] {
  return [
    ...problems.filter((p) => p.status === 'open').map((p): RedItem => ({
      id: redIdOf('job-failure', 'problem', p.id), source: 'job-failure', subsystem: 'failures', severity: severityOf(p.jobIds.length, s, p.decision === 'hold'),
      what: `A shared cause fails jobs: ${p.title}`, firstSeen: p.openedAt, lastSeen: p.updatedAt, count: p.jobIds.length,
      related: p.jobIds.length ? { jobId: p.jobIds[p.jobIds.length - 1]! } : {}, cause: p.title,
      fix: { text: 'Open its card on Failures. Fix the cause, then resolve the problem there: its held jobs run again.', command: 'hopper problem list', setting: '#failures' },
    })),
    ...handoffs.filter((h) => h.status === 'open').map((h): RedItem => ({
      id: redIdOf('job-failure', 'handoff', h.id), source: 'job-failure', subsystem: 'failures', severity: severityOf(1, s),
      what: 'A failed job waits on a person', firstSeen: h.openedAt, lastSeen: h.openedAt, count: 1, related: { jobId: h.jobId }, cause: h.summary,
      fix: { text: 'Open its card on Failures and take the resolution it recommends.', command: 'hopper handoff list', setting: '#failures' },
    })),
  ];
}

/** The index refreshes that are on and whose newest run failed (issue #3456 part 4): one item for each. */
export function indexRefreshItems(failed: readonly IndexRefreshView[], s: S, at: string): RedItem[] {
  return failed.map((r) => ({
    id: redIdOf('mcp-server', r.server, `refresh ${r.repo}`), source: 'mcp-server', subsystem: r.server, severity: severityOf(1, s),
    what: `The refresh of the shared index of ${r.server} for ${r.repo} failed`, firstSeen: r.lastRun?.endedAt ?? at, lastSeen: r.lastRun?.endedAt ?? at, count: 1, related: {},
    cause: r.lastRun?.problem ?? `exit code ${r.lastRun?.exit ?? 'unknown'}`,
    fix: { text: 'Read the run\'s output, correct the cause, then run the refresh again. Until then jobs read the index of an older commit.', command: `hopper mcp refresh runs ${r.server} ${r.repo}`, setting: '#settings/security-controls' },
  }));
}

/** The attached MCP servers whose last check failed (issue #3456 part 3): one item for each server, or for each of its machines. */
export function mcpServerItems(failing: readonly McpCheck[], s: S): RedItem[] {
  return failing.map((c) => ({
    id: redIdOf('mcp-server', c.server, c.machine ?? 'remote'), source: 'mcp-server', subsystem: c.server, severity: severityOf(1, s),
    what: `The shared MCP server ${c.server} fails its check${c.machine ? ` on ${c.machine}` : ''}`, firstSeen: c.since, lastSeen: c.at, count: 1, related: {}, cause: c.why ?? 'no reason',
    fix: { text: 'Correct the server or its definition in the MCP registry, then check it again. Until a check works, new jobs do not get it.', command: `hopper mcp check ${c.server}`, setting: '#settings/security-controls' },
  }));
}
