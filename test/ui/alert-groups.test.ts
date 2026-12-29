// Issue #3501: the open usage alerts on the Usage view, grouped by their rule. Pure.
import { describe, expect, it } from 'vitest';
import type { UsageAlert } from '../../src/domain/usage-alerts.ts';
import { alertGroups, groupLine, localTime } from '../../ui/src/model/alert-groups.ts';

const NOW = Date.parse('2026-12-02T12:00:00Z');
const alert = (id: string, extra: Partial<UsageAlert> = {}): UsageAlert => ({
  id, rule: 'runaway-calls', kind: 'runaway', severity: 'warning', metric: 'calls', windowMinutes: 10, action: 'notify', subject: 'job:j1', jobId: 'j1',
  period: '', threshold: 200, used: 240, cap: 200, unit: 'calls', base: 'b', key: `k${id}`, text: `Alert ${id}.`, raisedAt: '2026-12-02T11:30:00.000Z', ...extra,
});

describe('open alerts grouped by rule (issue #3501)', () => {
  it('puts the alerts of one rule in one group, with their count, newest words and time, jobs and repositories', () => {
    const groups = alertGroups({ alerts: [
      alert('a1', { raisedAt: '2026-12-02T10:00:00.000Z', repo: 'o/b' }), alert('a2', { jobId: 'j2', repo: 'o/a' }), alert('a3', { jobId: 'j2' }),
    ] }, NOW);
    expect(groups).toEqual([{
      rule: 'runaway-calls', severity: 'warning', count: 3, text: 'Alert a2.', latestAt: '2026-12-02T11:30:00.000Z',
      jobIds: ['j1', 'j2'], repos: ['o/a', 'o/b'], acknowledge: ['a2', 'a3', 'a1'], snooze: ['a2', 'a3', 'a1'],
    }]);
    expect(groupLine(groups[0]!)).toBe(`3 open · newest ${localTime('2026-12-02T11:30:00.000Z')} · o/a, o/b, 2 jobs`);
  });

  it('leaves out an alert that cleared, was acknowledged or is snoozed, and puts the most severe group first', () => {
    const groups = alertGroups({ alerts: [
      alert('w1'), alert('c1', { rule: 'budget', severity: 'critical', jobId: undefined, raisedAt: '2026-12-01T09:00:00.000Z' }),
      alert('gone', { clearedAt: '2026-12-02T11:50:00.000Z' }), alert('ack', { acknowledgedAt: '2026-12-02T11:40:00.000Z' }),
      alert('zz', { snoozedUntil: '2026-12-02T13:00:00.000Z' }),
    ] }, NOW);
    expect(groups.map((g) => [g.rule, g.count])).toEqual([['budget', 1], ['runaway-calls', 1]]);
    expect(groupLine(groups[0]!)).toBe(`1 open · newest ${localTime('2026-12-01T09:00:00.000Z')}`);
    expect(alertGroups(undefined, NOW)).toEqual([]);
  });

  it('writes a time in the reader\'s own time zone', () => {
    const d = new Date('2026-12-02T11:30:00.000Z');
    const two = (n: number) => String(n).padStart(2, '0');
    expect(localTime(d.toISOString())).toBe(`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`);
    expect(localTime('not a time')).toBe('not a time');
  });
});
