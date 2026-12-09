// `hopper red` (issue #3341, src/cli-operator-red.ts): the health list from GET /api/red, exit 1 while an item is red;
// --red leaves out the cleared items; `hopper red settings` reads the knobs; a bad line is the usage.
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

  it.each([[['list']], [['settings', 'x']], [['settings', '--red']]])('%j is the usage', (args) => {
    expect(() => redCall(args)).toThrow(/^usage: hopper red/);
  });
});
