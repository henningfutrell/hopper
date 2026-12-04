// Issue #3175 part 7: the settings of the wake-on-change monitors — the defaults when never set, the most specific scope
// wins, a kind that is off makes its wait the one it was before the monitor, and the bound's interval and `park`.
import { describe, expect, it } from 'vitest';
import { NO_MONITOR_SETTINGS, effectiveMonitors, monitorKindOf, monitorSettingsCounts, normalMonitorSettings, boundedCheck, afterMonitorCheck, type MonitorSettings } from '../../src/domain/monitor-settings.ts';
import { DEADLINE_MS, conditionOf, newCheck } from '../../src/domain/wait-checks.ts';
import type { Job, JobWait } from '../../src/domain/types.ts';

const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const job = (on: JobWait['on'], checkLine?: string): Pick<Job, 'id' | 'status' | 'wait' | 'source'> => ({
  id: 'j1', status: 'waiting_on', source: { source: 'github', kind: 'github', key: 'k', repo: 'octo/tools', number: 7 },
  wait: { for: 'x', since: new Date(T0).toISOString(), ...(on ? { on } : {}), ...(checkLine ? { checkLine } : {}) },
});

describe('the monitor settings (issue #3175 part 7)', () => {
  it('when never set: every kind on, the kind\'s own interval, a day, then overdue', () => {
    const e = effectiveMonitors(NO_MONITOR_SETTINGS, { repo: 'octo/tools', source: 'github' });
    for (const k of Object.values(e.kinds)) expect(k).toEqual({ on: true, from: 'default' });
    expect(e.maxEveryMs).toEqual({ from: 'default' });
    expect(e.deadlineMs).toEqual({ ms: DEADLINE_MS, from: 'default' });
    expect(e.atBound).toEqual({ action: 'overdue', from: 'default' });
  });

  it('takes each value from the most specific scope: the repository, its org, the job source, all', () => {
    const s: MonitorSettings = {
      all: { everyMinutes: 10, atBound: 'park' },
      sources: { github: { kinds: { deployment: false }, deadlineHours: 4 } },
      orgs: { octo: { kinds: { deployment: true, branch: false }, deadlineHours: 2 } },
      repos: { 'octo/tools': { kinds: { branch: true }, atBound: 'end' } },
    };
    const e = effectiveMonitors(s, { repo: 'Octo/Tools', source: 'github' });
    expect(e.kinds.branch).toEqual({ on: true, from: 'repo' });
    expect(e.kinds.deployment).toEqual({ on: true, from: 'org' });
    expect(e.deadlineMs).toEqual({ ms: 2 * 3600_000, from: 'org' });
    expect(e.atBound).toEqual({ action: 'end', from: 'repo' });
    expect(e.maxEveryMs).toEqual({ ms: 600_000, from: 'all' });
    const other = effectiveMonitors(s, { repo: 'other/site', source: 'github' });
    expect(other.kinds.deployment).toEqual({ on: false, from: 'source' });
    expect(other.deadlineMs).toEqual({ ms: 4 * 3600_000, from: 'source' });
  });

  it('keeps orgs and repositories in lowercase, drops a scope that sets nothing, and counts the kinds off', () => {
    const s = normalMonitorSettings({ all: {}, orgs: { Octo: { kinds: { signal: false } } }, repos: { 'Octo/Tools': {} }, sources: { github: { everyMinutes: 5 } } });
    expect(s).toEqual({ all: {}, orgs: { octo: { kinds: { signal: false } } }, repos: {}, sources: { github: { everyMinutes: 5 } } });
    expect(monitorSettingsCounts(s)).toEqual({ orgs: 1, repos: 0, sources: 1, off: ['signal'], narrowed: [] });
  });

  it('a kind that is off makes the wait the one it was before the monitor', () => {
    const pr = job({ kind: 'pull_request', number: 8, about: 'change' });
    expect(monitorKindOf(conditionOf(pr))).toBe('pull_request');
    expect(conditionOf(pr, true)).toEqual({ kind: 'items_ended', refs: [{ kind: 'issue', repo: 'octo/tools', number: 8 }] });
    expect(conditionOf(job({ kind: 'item', number: 9, about: 'change' }), true)).toEqual({ kind: 'items_ended', refs: [{ kind: 'issue', repo: 'octo/tools', number: 9 }] });
    const branch = job({ kind: 'branch', branch: 'main' }, 'in 20m');
    expect(monitorKindOf(conditionOf(branch))).toBe('branch');
    expect(conditionOf(branch, true)).toEqual({ kind: 'recheck', at: new Date(T0 + 20 * 60_000).toISOString() });
    expect(conditionOf(job({ kind: 'signal', link: { kind: 'incident', ref: 'pd-42' } }), true)).toEqual({ kind: 'none' });
  });

  it('applies the deadline it gives, the longest time between checks, and no overdue to park', () => {
    const check = newCheck(job({ kind: 'pull_request', number: 8, about: 'change' }), T0);
    const bounded = boundedCheck(check, T0, 3600_000);
    expect(bounded.deadline).toBe(new Date(T0 + 3600_000).toISOString());
    const park = effectiveMonitors({ ...NO_MONITOR_SETTINGS, all: { atBound: 'park', everyMinutes: 2 } }, {});
    let c = { ...bounded, everyMs: 60_000 };
    for (let now = T0; now < T0 + 3 * 3600_000; now += 120_000) {
      const next = afterMonitorCheck(c, 'did not change', now, false, park);
      expect(next.overdue).toBe(false);
      expect(Date.parse(next.check.nextCheckAt) - now).toBeLessThanOrEqual(120_000);
      c = next.check;
    }
    expect(c.overdueAt).toBeUndefined();
    const overdue = afterMonitorCheck(bounded, 'did not change', T0 + 2 * 3600_000, false, effectiveMonitors(NO_MONITOR_SETTINGS, {}));
    expect(overdue.overdue).toBe(true);
  });
});
