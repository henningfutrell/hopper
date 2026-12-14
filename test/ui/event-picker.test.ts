// The webhook form's event picker model (issue #3345): groups by domain, search over names and summaries, select all
// and clear in a group, and presets.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EVENT_TYPES } from '../../ui/src/model/event-types.ts';
import { applyPreset, EVENT_PRESETS, eventGroups, filterGroups, matchesQuery, OTHER_DOMAIN, selectedCount, setEvents } from '../../ui/src/model/event-picker.ts';

const summaries = JSON.parse(readFileSync(join(import.meta.dirname, '../../ui/src/model/event-summaries.json'), 'utf8')) as Record<string, string>;
const preset = (id: string) => EVENT_PRESETS.find((p) => p.id === id)!;

describe('eventGroups', () => {
  const groups = eventGroups();

  it('holds every event type once, the domains people look for first and "other" last', () => {
    expect(groups.flatMap((g) => g.types).sort()).toEqual([...EVENT_TYPES].sort());
    expect(groups.slice(0, 4).map((g) => g.domain)).toEqual(['job', 'question', 'proposal', 'research']);
    expect(groups.at(-1)!.domain).toBe(OTHER_DOMAIN);
  });

  it('puts a domain of one type in "other"', () => {
    expect(eventGroups(['a.x', 'a.y', 'b.x', 'c.x'])).toEqual([{ domain: 'a', types: ['a.x', 'a.y'] }, { domain: OTHER_DOMAIN, types: ['b.x', 'c.x'] }]);
  });
});

describe('search', () => {
  it('matches every word of the query in the name or the summary, case ignored', () => {
    expect(matchesQuery('job.failed', 'A job ended with an error', 'JOB err')).toBe(true);
    expect(matchesQuery('job.failed', 'A job ended with an error', 'job lane')).toBe(false);
  });

  it('a few characters find an event: only the groups and types that match stay', () => {
    const found = filterGroups(eventGroups(), 'wait_over', summaries);
    expect(found).toEqual([{ domain: 'job', types: ['job.wait_overdue'] }]);
    expect(filterGroups(eventGroups(), '  ', summaries)).toHaveLength(eventGroups().length);
  });

  it('puts a match by name before a match by summary only, in a group and among groups', () => {
    const groups = [{ domain: 'a', types: ['a.x', 'a.y'] }, { domain: 'b', types: ['b.fail'] }];
    const found = filterGroups(groups, 'fail', { 'a.x': 'it failed', 'a.y': 'ok', 'b.fail': '' });
    expect(found).toEqual([{ domain: 'b', types: ['b.fail'] }, { domain: 'a', types: ['a.x'] }]);
    const jobs = filterGroups(eventGroups(), 'fail', summaries).find((g) => g.domain === 'job')!.types;
    expect(jobs.indexOf('job.work_discard_failed')).toBeLessThan(jobs.indexOf('job.rerun'));
  });
});

describe('group select all and clear', () => {
  it('select all adds a group in the choices order, and drops "*"', () => {
    expect(setEvents(['*'], ['auth.failed', 'auth.pending'], true)).toEqual(['auth.pending', 'auth.failed']);
    expect(setEvents(['job.failed'], ['auth.pending'], true)).toEqual(['job.failed', 'auth.pending']);
  });

  it('clear takes the group off and keeps the rest', () => {
    expect(setEvents(['job.failed', 'auth.pending', 'auth.failed'], ['auth.pending', 'auth.failed'], false)).toEqual(['job.failed']);
  });

  it('counts the selected types of a group, all of them with "*"', () => {
    expect(selectedCount(['auth.pending', 'job.failed'], ['auth.pending', 'auth.failed'])).toBe(1);
    expect(selectedCount(['*'], ['auth.pending', 'auth.failed'])).toBe(2);
  });
});

describe('presets', () => {
  it('"Needs a person" holds the escalations to a person, the asks and the overdue waits', () => {
    const events = preset('needs-a-person').events;
    for (const t of ['question.escalated_to_human', 'proposal.escalated_to_human', 'research.escalated_to_human', 'auth.pending', 'job.wait_overdue', 'vault.grant_asked']) {
      expect(events).toContain(t);
    }
    expect(events).not.toContain('job.finished');
  });

  it('"Failures" holds the failed events, "Lifecycle" a job from queued to its end', () => {
    expect(preset('failures').events).toEqual(expect.arrayContaining(['job.failed', 'update.failed', 'machine.offline', 'failure.grouped']));
    expect(preset('failures').events).not.toContain('job.finished');
    expect(preset('lifecycle').events).toEqual(expect.arrayContaining(['job.queued', 'job.started', 'job.finished', 'job.failed', 'job.cancelled']));
  });

  it('a preset adds to the selection; "Everything" is "*" alone', () => {
    expect(applyPreset(['lane.opened'], preset('lifecycle'))).toEqual(expect.arrayContaining(['lane.opened', 'job.queued']));
    expect(applyPreset(['lane.opened'], preset('everything'))).toEqual(['*']);
    for (const p of EVENT_PRESETS) for (const t of p.events) expect(t === '*' || EVENT_TYPES.includes(t as never), t).toBe(true);
  });
});
