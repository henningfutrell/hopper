// Issue #3294 part 1: the taxonomy role. The bundled default-taxonomy names every role and behavior when the plugins config
// names none; a taxonomy plugin selected through the plugins edit is read at once, with no restart. One that cannot run, gives
// a taxonomy the checks refuse, throws or hangs is stood in for by the default, with the reason in GET /api/plugins.
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_BEHAVIOR_TAXONOMY, type BehaviorTaxonomy } from '../../src/domain/behavior-taxonomy.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { createPluginHost, type PluginHost } from '../../src/plugins/index.ts';
import { PLUGINS } from '../../src/plugins/plugins-config.ts';
import type { PluginDefinition } from '../../src/plugins/sdk.ts';
import { buildTaxonomy } from '../../src/plugins/taxonomy-slot.ts';
import { useTempConfig } from '../support/config.ts';
import { fakeKit, fixedClock, useTempDirs } from './support.ts';

const temp = useTempDirs();
const records = useTempConfig();
let host: PluginHost | undefined;
afterEach(() => { host?.stop(); host = undefined; });

/** The default taxonomy with the Executors role named Agents and the layout check left out. */
const narrowed = (): BehaviorTaxonomy => {
  const t = structuredClone(DEFAULT_BEHAVIOR_TAXONOMY) as BehaviorTaxonomy;
  t.roles = t.roles.map((r) => (r.id === 'executor' ? { ...r, title: 'Agents' } : r));
  t.catalogs['ui-audit-check'] = t.catalogs['ui-audit-check'].filter((e) => e.id !== 'layout');
  return t;
};
const agents: PluginDefinition<'taxonomy'> = {
  id: 'agents-taxonomy', role: 'taxonomy', describe: 'names the executors agents',
  async detect() { return { status: 'available' }; },
  create() { return { taxonomy: async () => narrowed() }; },
};
const unknownRole: PluginDefinition<'taxonomy'> = {
  ...agents, id: 'advisor-taxonomy',
  create() { return { taxonomy: () => ({ ...narrowed(), roles: [...narrowed().roles, { id: 'advisor', title: 'Advisors' }] }) }; },
};
/** Part 4: the default taxonomy with the router, the advisors and the queue sorter left out: those roles are off. */
const quiet: PluginDefinition<'taxonomy'> = {
  ...agents, id: 'quiet-taxonomy',
  create() { return { taxonomy: () => ({ ...narrowed(), roles: narrowed().roles.filter((r) => !['router', 'advisor', 'queue-sorter'].includes(r.id)) }) }; },
};
const throwing: PluginDefinition<'taxonomy'> = { ...agents, id: 'throwing-taxonomy', create() { return { taxonomy: () => { throw new Error('no file'); } }; } };
const hanging: PluginDefinition<'taxonomy'> = { ...agents, id: 'hanging-taxonomy', create() { return { taxonomy: () => new Promise<never>(() => {}) }; } };

function start(file?: object) {
  const dir = temp();
  const config = records();
  if (file !== undefined) config.set(PLUGINS, file);
  host = createPluginHost({
    pluginDir: join(dir, 'plugins'), config, dataDir: dir, clock: fixedClock, logger: { info() {}, warn() {} }, kit: fakeKit(),
    builtins: [...BUILTIN_PLUGINS, agents, unknownRole, quiet, throwing, hanging], defaultExecutors: [{ name: 'test', plugin: 'test' }], intervalMs: 30,
  });
  return host;
}

describe('the taxonomy role (issue #3294)', () => {
  it('is a role, filled by the bundled default-taxonomy when the plugins config names none', async () => {
    const h = start();
    await h.start();
    const r = h.report();
    expect(r.roles).toContain('taxonomy');
    expect(r.taxonomy).toMatchObject({ instance: { name: 'default-taxonomy', plugin: 'default-taxonomy' }, active: 'default-taxonomy', fallback: false });
    expect(r.taxonomy.taxonomy).toEqual(DEFAULT_BEHAVIOR_TAXONOMY);
    expect(h.taxonomy()).toEqual(DEFAULT_BEHAVIOR_TAXONOMY);
    expect(r.plugins.find((p) => p.id === 'default-taxonomy')).toMatchObject({ role: 'taxonomy', builtin: true, detection: { status: 'available' } });
    expect(r.instances).toContainEqual({ role: 'taxonomy', instance: { name: 'default-taxonomy', plugin: 'default-taxonomy' } });
  });

  it('a taxonomy selected through the plugins edit is read at once, and the default comes back when it is selected again', async () => {
    const h = start();
    await h.start();
    const picked = await h.edit({ action: 'select', role: 'taxonomy', plugin: 'agents-taxonomy', version: h.report().config.version });
    expect(picked.ok).toBe(true);
    expect(h.report().taxonomy).toMatchObject({ instance: { name: 'agents-taxonomy', plugin: 'agents-taxonomy' }, active: 'agents-taxonomy', fallback: false });
    expect(h.taxonomy().roles.find((r) => r.id === 'executor')?.title).toBe('Agents');
    expect(h.taxonomy().catalogs['ui-audit-check'].map((e) => e.id)).not.toContain('layout');

    expect((await h.edit({ action: 'select', role: 'taxonomy', plugin: 'default-taxonomy', version: h.report().config.version })).ok).toBe(true);
    expect(h.taxonomy()).toEqual(DEFAULT_BEHAVIOR_TAXONOMY);
  });

  it('a taxonomy the checks refuse is stood in for by the default, with the reason', async () => {
    const h = start({ version: 1, taxonomy: { name: 'mine', plugin: 'advisor-taxonomy' } });
    await h.start();
    expect(h.report().taxonomy).toMatchObject({ instance: { name: 'mine' }, active: 'default-taxonomy', fallback: true, reason: expect.stringMatching(/refused: .*advisor/) });
    expect(h.taxonomy()).toEqual(DEFAULT_BEHAVIOR_TAXONOMY);
  });

  // Part 4: a role the taxonomy leaves out is off. No instance of it is built; a role with one slot runs its built-in stand-in.
  // The plugins config keeps its instances, so the role runs them again when a taxonomy names it.
  it('a role the taxonomy leaves out is off: none of its instances run, and the plugins config keeps them', async () => {
    const h = start({ version: 1, taxonomy: { name: 'quiet', plugin: 'quiet-taxonomy' }, router: { name: 'gate', plugin: 'gate-router' }, queueSorter: { name: 'oldest', plugin: 'oldest-first' } });
    await h.start();
    const r = h.report();
    expect(r.taxonomy).toMatchObject({ active: 'quiet-taxonomy', fallback: false });
    expect(r.advisors.instances).toEqual([]);
    expect(r.router).toMatchObject({ instance: { plugin: 'pass-through' }, active: 'pass-through' });
    expect(r.queueSorter).toMatchObject({ instance: { plugin: 'priority' }, active: 'priority' });
    expect(r.instances).toContainEqual({ role: 'advisor', instance: { name: 'designer', plugin: 'designer' } });
    expect(r.instances).toContainEqual({ role: 'queue-sorter', instance: { name: 'oldest', plugin: 'oldest-first', options: {} } });
    expect(r.instances).toContainEqual({ role: 'router', instance: { name: 'gate', plugin: 'gate-router', options: {} } });
    expect(r.executors.instances.map((e) => e.instance.name)).toEqual(['test']);

    expect((await h.edit({ action: 'select', role: 'taxonomy', plugin: 'default-taxonomy', version: h.report().config.version })).ok).toBe(true);
    expect(h.report().advisors.instances.map((a) => a.instance.name)).toEqual(['designer']);
    expect(h.report().queueSorter).toMatchObject({ instance: { name: 'oldest' } });
  });

  it('an unknown plugin, a throw or no answer in time falls back the same way', async () => {
    const deps = { find: (id: string) => [...BUILTIN_PLUGINS, throwing, hanging].find((p) => p.id === id), kit: fakeKit(), logger: { info() {}, warn() {} }, clock: fixedClock, dataDir: temp() } as never;
    expect(await buildTaxonomy({ name: 'x', plugin: 'nope' }, deps)).toMatchObject({ plugin: 'default-taxonomy', fallback: 'unknown taxonomy plugin nope' });
    expect(await buildTaxonomy({ name: 'x', plugin: 'throwing-taxonomy' }, deps)).toMatchObject({ plugin: 'default-taxonomy', fallback: expect.stringContaining('no file') });
    expect(await buildTaxonomy({ name: 'x', plugin: 'hanging-taxonomy' }, deps, 20)).toMatchObject({ plugin: 'default-taxonomy', fallback: expect.stringContaining('gave no taxonomy') });
  });
});
