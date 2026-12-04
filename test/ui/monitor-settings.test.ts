// Settings → Monitors in the UI (issue #3175 part 7), pure: the scopes of their own as text lines and back, the refusal of a
// line it cannot read, and the one-line summary of what applies to all the user's work.
import { describe, expect, it } from 'vitest';
import { effectiveMonitors, NO_MONITOR_SETTINGS } from '../../src/domain/monitor-settings.ts';
import { formatScopes, isMonitorSettingsView, monitorsSummary, parseScopes } from '../../ui/src/model/monitor-settings.ts';

describe('the Monitors panel', () => {
  it('writes each scope of its own as a line, and reads the lines back', () => {
    const s = { all: {}, orgs: { octo: { kinds: { branch: false } } }, repos: { 'octo/tools': { kinds: { deployment: false, signal: true }, everyMinutes: 10, deadlineHours: 6, atBound: 'end' as const } }, sources: { github: { atBound: 'park' as const } } };
    const text = formatScopes(s);
    expect(text).toBe('source github bound:park\norg octo off:branch\nrepo octo/tools off:deployment on:signal every:10 deadline:6 bound:end');
    expect(parseScopes(text)).toEqual({ orgs: s.orgs, repos: s.repos, sources: s.sources });
    expect(parseScopes('\n# a note\n')).toEqual({ orgs: {}, repos: {}, sources: {} });
  });

  it('writes the changes that wake a kind as wake:<kind>=<changes>, and reads them back (part 8)', () => {
    const s = { all: {}, orgs: {}, repos: { 'octo/tools': { changes: { pull_request: ['review', 'checks_failed'], issue: [] } } }, sources: {} };
    const text = formatScopes(s);
    expect(text).toBe('repo octo/tools wake:pull_request=review,checks_failed wake:issue=');
    expect(parseScopes(text)).toEqual({ orgs: {}, repos: s.repos, sources: {} });
    expect(parseScopes('repo octo/tools wake:pull_request=tweet')).toMatchObject({ error: expect.stringContaining('"tweet" is no change of pull_request') });
    expect(parseScopes('repo octo/tools wake:signal=received')).toMatchObject({ error: expect.stringContaining('"wake:signal=received" is not') });
  });

  it('says which kinds wake on some of their changes only (part 8)', () => {
    expect(monitorsSummary(effectiveMonitors({ ...NO_MONITOR_SETTINGS, all: { changes: { issue: ['comment'] } } }, {})))
      .toBe('Every kind on; checked each kind\'s own interval (at most 30 minutes, 5 for a Signal); deadline 24 hours, then overdue. Wakes on some changes only: issue (comment).');
  });

  it('writes the Signal of a change as signals:on or signals:off, and says so in the summary (part 9)', () => {
    const s = { all: {}, orgs: { octo: { signals: true } }, repos: { 'octo/tools': { signals: false } }, sources: {} };
    const text = formatScopes(s);
    expect(text).toBe('org octo signals:on\nrepo octo/tools signals:off');
    expect(parseScopes(text)).toEqual({ orgs: s.orgs, repos: s.repos, sources: {} });
    expect(parseScopes('repo octo/tools signals:maybe')).toMatchObject({ error: expect.stringContaining('signals:<on|off>') });
    expect(monitorsSummary(effectiveMonitors({ ...NO_MONITOR_SETTINGS, all: { signals: true } }, {})))
      .toBe('Every kind on; checked each kind\'s own interval (at most 30 minutes, 5 for a Signal); deadline 24 hours, then overdue. Each change that wakes a job is kept as a Signal.');
  });

  it('names the first line it cannot read, and why', () => {
    expect(parseScopes('team octo off:branch')).toEqual({ error: 'Line 1: start with org, repo or source, then its name' });
    expect(parseScopes('org octo\nrepo tools every:5')).toEqual({ error: 'Line 2: a repository is owner/name' });
    expect(parseScopes('repo octo/tools every:0')).toMatchObject({ error: expect.stringContaining('"every:0" is not') });
    expect(parseScopes('repo octo/tools off:alarm')).toMatchObject({ error: expect.stringContaining('"off:alarm" is not') });
  });

  it('says in one line what applies to all the work', () => {
    expect(monitorsSummary(effectiveMonitors(NO_MONITOR_SETTINGS, {})))
      .toBe('Every kind on; checked each kind\'s own interval (at most 30 minutes, 5 for a Signal); deadline 24 hours, then overdue.');
    expect(monitorsSummary(effectiveMonitors({ ...NO_MONITOR_SETTINGS, all: { kinds: { deployment: false }, everyMinutes: 5, deadlineHours: 2, atBound: 'park' } }, {})))
      .toBe('Off: deployment; checked at most 5 minutes apart; deadline 2 hours, then stay parked.');
  });

  it('refuses an answer that is not the settings', () => {
    expect(isMonitorSettingsView({})).toBe(false);
    expect(isMonitorSettingsView({ settings: NO_MONITOR_SETTINGS, effective: effectiveMonitors(NO_MONITOR_SETTINGS, {}) })).toBe(true);
  });
});
