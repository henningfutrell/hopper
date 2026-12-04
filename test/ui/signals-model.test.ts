// Issue #3164 part 7: the Signals in the UI, their pure parts — the words of a Signal's trust and links, the groups of
// related Signals with the jobs of the waiting room a person can join, and the Signal rules form.
import { describe, expect, it } from 'vitest';
import type { IntakeSignal } from '../../src/domain/signals.ts';
import type { RoomEntry } from '../../src/domain/waiting-room.ts';
import { groupRows, linkText, ruleDraftOf, rulesOf, type RuleDraft } from '../../ui/src/model/signals.ts';

const signal = (n: number, jobIds: string[], links: IntakeSignal['links']): IntakeSignal => ({
  id: `sig_${n}`, key: `k${n}`, sourceType: 'github-account', source: 'github', summary: `Signal ${n}`, links, payload: {}, provenance: { author: 'octo' },
  trust: 'trusted', priority: 50, hot: false, wait: false, receivedAt: '2026-12-03T10:00:00.000Z', jobIds,
});
const room = (jobId: string, o: Partial<RoomEntry> = {}): RoomEntry => ({
  jobId, priority: 50, queuedAt: '2026-12-03T10:00:00.000Z', kind: 'default', reason: 'waiting room: the default is to wait', ready: true, on: [], dependsOn: [], ...o,
});
const PR = { kind: 'pull-request' as const, ref: 'octo/app#9' };
const draft = (o: Partial<RuleDraft> = {}): RuleDraft => ({ name: 'alerts', scope: '', target: '', labels: '', links: '', minPriority: '', approve: false, hot: true, ...o });

describe('the Signals in the UI (issue #3164 part 7)', () => {
  it('names a link by its kind and its ref', () => {
    expect(linkText(PR)).toBe('pull request octo/app#9');
    expect(linkText({ kind: 'incident', ref: 'inc-7' })).toBe('incident inc-7');
  });

  it('a group lists its Signals and offers to join its jobs in the room into the first one, in the room order', () => {
    const signals = [signal(1, ['j1'], [PR]), signal(2, ['j2'], [PR]), signal(3, ['j3'], [PR]), signal(4, ['j4'], [{ kind: 'thread', ref: 't' }])];
    const [g] = groupRows(signals, [{ link: PR, signalIds: ['sig_1', 'sig_2', 'sig_3'] }], [room('j3'), room('j9'), room('j1')]);
    expect(g!.signals.map((s) => s.id)).toEqual(['sig_1', 'sig_2', 'sig_3']);
    expect(g!.roomJobIds).toEqual(['j3', 'j1']);
    expect(g!.join).toEqual({ into: 'j3', jobIds: ['j1'] });
  });

  it('joins into the job of the group others are joined into already, and leaves out a job joined already', () => {
    const signals = [signal(1, ['j1'], [PR]), signal(2, ['j2'], [PR]), signal(3, ['j3'], [PR])];
    const rows = groupRows(signals, [{ link: PR, signalIds: ['sig_1', 'sig_2', 'sig_3'] }], [room('j1'), room('j2', { joinedInto: 'j3' }), room('j3'), room('j4')]);
    expect(rows[0]!.join).toEqual({ into: 'j3', jobIds: ['j1'] });
  });

  it('offers no join when fewer than two of the group\'s jobs wait in the room', () => {
    const signals = [signal(1, ['j1'], [PR]), signal(2, [], [PR])];
    expect(groupRows(signals, [{ link: PR, signalIds: ['sig_1', 'sig_2'] }], [room('j1')])[0]!.join).toBeUndefined();
  });

  it('reads the rules form: lists apart by commas, a scope with its target, and the empty fields not set', () => {
    const rule = { name: 'pages', scope: 'source' as const, target: 'alerts', labels: ['sev1', 'page'], links: ['incident' as const], minPriority: 80, approve: true, hot: true };
    expect(ruleDraftOf(rule)).toEqual({ name: 'pages', scope: 'source', target: 'alerts', labels: 'sev1, page', links: 'incident', minPriority: '80', approve: true, hot: true });
    expect(rulesOf([ruleDraftOf(rule)])).toEqual({ ok: true, rules: [rule] });
    expect(rulesOf([draft({ name: ' hot ones ' })])).toEqual({ ok: true, rules: [{ name: 'hot ones', approve: false, hot: true }] });
  });

  it('says what is wrong with the rules form before it is sent', () => {
    expect(rulesOf([draft({ name: '' })])).toMatchObject({ ok: false, error: expect.stringContaining('name') });
    expect(rulesOf([draft(), draft({ name: 'Alerts' })])).toMatchObject({ ok: false, error: expect.stringContaining('Two rules') });
    expect(rulesOf([draft({ hot: false })])).toMatchObject({ ok: false, error: expect.stringContaining('approve') });
    expect(rulesOf([draft({ scope: 'repo' })])).toMatchObject({ ok: false, error: expect.stringContaining('target') });
    expect(rulesOf([draft({ scope: 'repo', target: 'app' })])).toMatchObject({ ok: false, error: expect.stringContaining('owner/name') });
    expect(rulesOf([draft({ links: 'incident, ticket' })])).toMatchObject({ ok: false, error: expect.stringContaining('ticket') });
    expect(rulesOf([draft({ minPriority: '101' })])).toMatchObject({ ok: false, error: expect.stringContaining('0 to 100') });
    expect(rulesOf([draft({ approve: true })])).toMatchObject({ ok: false, error: expect.stringContaining('scope or a condition') });
  });
});
