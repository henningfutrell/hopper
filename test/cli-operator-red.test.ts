// `hopper red` (issue #3341, src/cli-operator-red.ts): the health list from GET /api/red, exit 1 while an item is red;
// --red leaves out the cleared items; `hopper red settings` reads the knobs; `hopper red resync` (issue #3406) reads the
// ledger on GitHub again and exits 1 while the ledger-vs-GitHub watcher still finds drift; a bad line is the usage.
// `hopper red compare` (issue #3405) reads a list saved before on stdin, prints what changed since, and exits 1 when a
// critical item is new.
import { describe, expect, it } from 'vitest';
import { perform } from '../src/cli-operator-call.ts';
import { redCall } from '../src/cli-operator-red.ts';

const list = { at: 'now', red: 1, items: [{ id: 'a' }, { id: 'b', clearedAt: 'then' }] };

describe('hopper red (issue #3341)', () => {
  it('prints the list and exits 1 while an item is red, 0 when none is', async () => {
    const out: string[] = [];
    expect(redCall([])).toMatchObject({ role: 'viewer', path: '/api/red' });
    expect(await perform(redCall([]), async () => list, { out: (t) => out.push(t) })).toBe(1);
    expect(JSON.parse(out.join(''))).toEqual(list);
    expect(await perform(redCall([]), async () => ({ ...list, red: 0 }), { out: () => {} })).toBe(0);
  });

  it('--red leaves out the cleared items; settings reads the knobs', async () => {
    const out: string[] = [];
    await perform(redCall(['--red']), async () => list, { out: (t) => out.push(t) });
    expect(JSON.parse(out.join('')).items).toEqual([{ id: 'a' }]);
    expect(redCall(['settings'])).toEqual({ role: 'viewer', path: '/api/red-settings' });
  });

  it('resync posts the resync and exits 1 while the watcher finds drift or failed (issue #3406)', async () => {
    const call = redCall(['resync']);
    expect(call).toMatchObject({ role: 'operator', path: '/ui/api/work-items/resync' });
    const sent: unknown[] = [];
    const answer = (watcher: unknown) => async (_path: string, body?: unknown) => { sent.push(body); return { recorded: 3, watcher }; };
    expect(await perform(call, answer({ drifts: [] }), { out: () => {} })).toBe(0);
    expect(sent).toEqual([{}]);
    expect(await perform(call, answer({ drifts: [{ kind: 'pull_request_state' }] }), { out: () => {} })).toBe(1);
    expect(await perform(call, answer({ drifts: [], error: 'no GitHub connection' }), { out: () => {} })).toBe(1);
  });

  it('compare prints the changes since the list on stdin, and exits 1 only when a critical item is new (issue #3405)', async () => {
    const at = '2026-12-14T10:00:00.000Z';
    const it_ = (id: string, severity: 'critical' | 'warning') => ({ id, source: 'lane', subsystem: 'l', severity, what: `w ${id}`, firstSeen: at, lastSeen: at, count: 1, related: {}, cause: 'c', fix: { text: 'f' } });
    const before = { at, red: 2, items: [it_('old', 'critical'), it_('gone', 'warning')] };
    const after = { at: '2026-12-14T10:05:00.000Z', red: 2, items: [it_('old', 'critical'), it_('new', 'critical')] };
    const call = redCall(['compare'], () => JSON.stringify(before));
    expect(call).toMatchObject({ role: 'viewer', path: '/api/red' });
    const out: string[] = [];
    expect(await perform(call, async () => after, { out: (t) => out.push(t) })).toBe(1);
    expect(JSON.parse(out.join(''))).toMatchObject({ before: at, after: after.at, newCritical: [{ id: 'new' }], new: [{ id: 'new' }], gone: [{ id: 'gone' }] });
    expect(await perform(redCall(['compare'], () => JSON.stringify(after)), async () => after, { out: () => {} })).toBe(0);
    expect(() => redCall(['compare'], () => 'not json')).toThrow(/no health list on stdin/);
    expect(() => redCall(['compare'], () => '{"at":"x"}')).toThrow(/no health list on stdin/);
  });

  it.each([[['list']], [['settings', 'x']], [['settings', '--red']], [['resync', 'x']], [['resync', '--red']], [['compare', 'x']]])('%j is the usage', (args) => {
    expect(() => redCall(args)).toThrow(/^usage: hopper red/);
  });
});
