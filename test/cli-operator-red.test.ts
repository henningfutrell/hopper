// `hopper red` (issue #3341, src/cli-operator-red.ts): the health list from GET /api/red, exit 1 while an item is red;
// --red leaves out the cleared items; `hopper red settings` reads the knobs; `hopper red resync` (issue #3406) reads the
// ledger on GitHub again and exits 1 while the ledger-vs-GitHub watcher still finds drift; a bad line is the usage.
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

  it.each([[['list']], [['settings', 'x']], [['settings', '--red']], [['resync', 'x']], [['resync', '--red']]])('%j is the usage', (args) => {
    expect(() => redCall(args)).toThrow(/^usage: hopper red/);
  });
});
