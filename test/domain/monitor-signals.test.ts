// Issue #3175 part 9: a monitor that makes a Signal. A change that wakes a job is kept as a Signal about what the monitor
// watches, once per state, so Signal correlation and the waits on a Signal see it. The setting `signals`, off when never set.
import { describe, expect, it } from 'vitest';
import { monitorSignalOf } from '../../src/domain/monitor-signals.ts';
import { NO_MONITOR_SETTINGS, effectiveMonitors, normalMonitorSettings } from '../../src/domain/monitor-settings.ts';
import { pullRequestMonitorOutcome, type MonitorMark } from '../../src/domain/monitors.ts';
import { changeOutcome, change } from '../../src/domain/monitor-changes.ts';

const URL = 'https://github.com/octo/tools/pull/8';
const mark = (fingerprint: string): MonitorMark => ({ fingerprint, observed: { state: 'open', head: 'a', checks: 'none', failing: [] } as never, observedAt: '2026-12-03T10:00:00.000Z' });

describe('a monitor that makes a Signal (issue #3175 part 9)', () => {
  it('a change that wakes the job carries the keys of its changes; a change that does not wake carries none', () => {
    const woke = changeOutcome(URL, [change('its checks failed', 'checks_failed'), change('new commits', 'commits')], ['checks_failed'], true, mark('f2'));
    expect(woke).toMatchObject({ met: true, keys: ['checks_failed'] });
    const quiet = changeOutcome(URL, [change('new commits', 'commits')], ['checks_failed'], true, mark('f2'));
    expect(quiet.met).toBe(false);
    expect('keys' in quiet).toBe(false);
    const ended = pullRequestMonitorOutcome({ url: URL, state: 'merged', checks: 'passing', reviews: [] }, mark('f1'), 0, 1);
    expect(ended).toMatchObject({ met: true, keys: ['ended'] });
  });

  it('makes the Signal of a pull request\'s change: its repository and the pull request as links, keyed by the state', () => {
    const s = monitorSignalOf({ kind: 'pr_changed', repo: 'Octo/Tools', number: 8 }, { note: `${URL} changed: its checks failed`, keys: ['checks_failed'], fingerprint: 'abc' }, 60);
    expect(s).toEqual({
      key: 'monitor:pr_changed:octo/tools#8@abc', sourceType: 'monitor', source: 'pull_request', summary: `${URL} changed: its checks failed`,
      links: [{ kind: 'repo', ref: 'octo/tools' }, { kind: 'pull-request', ref: 'octo/tools#8' }],
      payload: { repo: 'octo/tools' }, provenance: { author: '' }, trust: 'unjudged', priority: 60, hot: false, wait: false,
    });
  });

  it('an issue\'s change names the issue; a branch\'s or a deployment\'s change names the repository only', () => {
    const at = { note: 'n', keys: ['comment'], fingerprint: 'f' };
    expect(monitorSignalOf({ kind: 'issue_changed', repo: 'octo/tools', number: 7 }, at, 50)!.links).toEqual([{ kind: 'repo', ref: 'octo/tools' }, { kind: 'issue', ref: 'octo/tools#7' }]);
    const branch = monitorSignalOf({ kind: 'branch_changed', repo: 'octo/tools', branch: 'Main' }, at, 50)!;
    expect(branch).toMatchObject({ key: 'monitor:branch_changed:octo/tools@Main@f', source: 'branch', links: [{ kind: 'repo', ref: 'octo/tools' }] });
    expect(monitorSignalOf({ kind: 'deployment_changed', repo: 'octo/tools', environment: 'prod' }, at, 50)!.source).toBe('deployment');
  });

  it('makes no Signal of a wait on a Signal, or of a wait that is no monitor', () => {
    const at = { note: 'n', keys: [], fingerprint: 'f' };
    expect(monitorSignalOf({ kind: 'signal_received', link: { kind: 'incident', ref: 'pd-1' } }, at, 50)).toBeUndefined();
    expect(monitorSignalOf({ kind: 'job_ended', jobId: 'j' }, at, 50)).toBeUndefined();
  });

  it('the setting `signals`: off when never set, the most specific scope wins, kept only when a boolean', () => {
    expect(effectiveMonitors(NO_MONITOR_SETTINGS, {}).signals).toEqual({ on: false, from: 'default' });
    const s = normalMonitorSettings({ all: { signals: true }, orgs: {}, repos: { 'Octo/Tools': { signals: false } }, sources: { github: { signals: 'yes' as never } } });
    expect(s.sources).toEqual({});
    expect(effectiveMonitors(s, { repo: 'octo/tools' }).signals).toEqual({ on: false, from: 'repo' });
    expect(effectiveMonitors(s, { repo: 'octo/site' }).signals).toEqual({ on: true, from: 'all' });
  });
});
