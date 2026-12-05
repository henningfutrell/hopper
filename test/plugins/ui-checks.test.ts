// Issue #3294 part 5: the UI check role on the one plugin model. The nine mechanical UI audit checks are bundled plugins, the
// instances a plugins config with no `uiChecks` section has; an instance added or removed through the plugins edit applies at
// once, with no restart. A check fails open: one not configured, that cannot run, throws, answers a promise or answers out of
// bounds gives no finding on the visit and a problem to log, and the others answer on.
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { UiCheck, UiCheckVisit } from '../../src/domain/plugin-ui-checks.ts';
import { UI_AUDIT_CHECKS } from '../../src/domain/ui-audit-settings.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { createPluginHost, type PluginHost } from '../../src/plugins/index.ts';
import { PLUGINS } from '../../src/plugins/plugins-config.ts';
import type { PluginDefinition } from '../../src/plugins/sdk.ts';
import type { Built } from '../../src/plugins/source-slots.ts';
import { checkThrough } from '../../src/plugins/ui-check-slot.ts';
import { useTempConfig } from '../support/config.ts';
import { fakeKit, fixedClock, useTempDirs } from './support.ts';

const temp = useTempDirs();
const records = useTempConfig();
let host: PluginHost | undefined;
afterEach(() => { host?.stop(); host = undefined; });

/** A check that finds a page with no title. */
const noTitle: PluginDefinition<'ui-check'> = {
  id: 'no-title', role: 'ui-check', describe: 'finds a page with no title',
  async detect() { return { status: 'available' }; },
  create(ctx) { return { name: ctx.instanceName, inspect: (v: UiCheckVisit) => (v.observation.title ? [] : [{ detail: 'the page has no title' }]) }; },
};
const brokenCheck: PluginDefinition<'ui-check'> = { ...noTitle, id: 'broken-check', create() { throw new Error('no rules file'); } };

function start(file?: object) {
  const dir = temp();
  const config = records();
  if (file !== undefined) config.set(PLUGINS, file);
  host = createPluginHost({
    pluginDir: join(dir, 'plugins'), config, dataDir: dir, clock: fixedClock, logger: { info() {}, warn() {} }, kit: fakeKit(),
    builtins: [...BUILTIN_PLUGINS, noTitle, brokenCheck], defaultExecutors: [{ name: 'test', plugin: 'test' }], intervalMs: 30,
  });
  return host;
}

const BASE = 'https://app.example.test';
const visit = (over: Partial<UiCheckVisit['observation']> = {}): UiCheckVisit => ({
  target: 'app', slowMs: 3000, allowedActions: 1, state: { id: '/jobs', route: '/jobs', visits: 1, neverEnabled: [] },
  observation: { url: `${BASE}/jobs`, status: 200, title: 'Jobs', loadMs: 5, elements: [], consoleErrors: [], failedRequests: [], overflowX: false, a11y: [], ...over },
});

describe('the UI check role (issue #3294 part 5)', () => {
  it('is a role whose default is the nine bundled checks, each named after its check', async () => {
    const h = start();
    await h.start();
    const r = h.report();
    expect(r.roles).toContain('ui-check');
    expect(r.uiChecks.instances.map((i) => [i.instance.name, i.instance.plugin, i.active])).toEqual(UI_AUDIT_CHECKS.map((c) => [c, c, c]));
    for (const c of UI_AUDIT_CHECKS) expect(r.plugins.find((p) => p.id === c)).toMatchObject({ role: 'ui-check', builtin: true });
    expect(h.inspectUiChecks(visit({ overflowX: true, consoleErrors: ['boom'] }), UI_AUDIT_CHECKS)).toEqual({
      hits: [{ check: 'console-error', detail: 'boom' }, { check: 'layout', detail: 'the page is wider than its viewport' }], problems: [],
    });
  });

  it('an instance added through the plugins edit runs at once; one removed stops; none configured finds nothing', async () => {
    const h = start({ version: 1, uiChecks: [] });
    await h.start();
    expect(h.report().uiChecks).toEqual({ instances: [] });
    expect(h.inspectUiChecks(visit({ title: '', overflowX: true }), ['layout'])).toEqual({ hits: [], problems: ['check layout is no UI check of the plugins config'] });

    expect((await h.edit({ action: 'add', role: 'ui-check', plugin: 'no-title', name: 'title', version: h.report().config.version })).ok).toBe(true);
    expect(h.inspectUiChecks(visit({ title: '' }), ['title']).hits).toEqual([{ check: 'title', detail: 'the page has no title' }]);
    expect((await h.edit({ action: 'remove', role: 'ui-check', name: 'title', version: h.report().config.version })).ok).toBe(true);
    expect(h.inspectUiChecks(visit({ title: '' }), ['title']).hits).toEqual([]);
  });

  it('swaps a bundled check for the admin\'s under its name, and shows one that cannot run', async () => {
    const h = start({ version: 1, uiChecks: [{ name: 'layout', plugin: 'no-title' }, { name: 'broken', plugin: 'broken-check' }] });
    await h.start();
    expect(h.report().uiChecks.instances[1]).toMatchObject({ active: null, reason: expect.stringContaining('no rules file') });
    expect(h.inspectUiChecks(visit({ title: '', overflowX: true }), ['layout', 'broken'])).toEqual({
      hits: [{ check: 'layout', detail: 'the page has no title' }], problems: [expect.stringMatching(/^check broken cannot run: .*no rules file/)],
    });
  });

  it('a check whose option is set runs with it', async () => {
    const h = start({ version: 1, uiChecks: [{ name: 'never-enabled', plugin: 'never-enabled', options: { visits: 5 } }] });
    await h.start();
    const at = (visits: number): UiCheckVisit => ({ ...visit(), state: { ...visit().state, visits, neverEnabled: ['button#save'] } });
    expect(h.inspectUiChecks(at(3), ['never-enabled']).hits).toEqual([]);
    expect(h.inspectUiChecks(at(5), ['never-enabled']).hits).toEqual([{ check: 'never-enabled', detail: 'button#save was never enabled in 5 visits' }]);
  });
});

describe('a visit through the UI checks', () => {
  const built = (name: string, inspect: UiCheck['inspect']): Built<UiCheck> => ({ spec: { name, plugin: 'p' }, detection: { status: 'available' }, plugin: 'p', instance: { name, inspect } });

  it('skips a check that throws, answers a promise or answers out of bounds, and says why; the others answer in the target\'s order', () => {
    const r = checkThrough([
      built('fine', () => [{ detail: 'one' }]),
      built('throws', () => { throw new Error('bad selector'); }),
      built('promise', (() => Promise.resolve([])) as never),
      built('garbage', () => [{ detail: '' }]),
      built('extra', () => [{ detail: 'x', rule: 'y' }] as never),
      built('many', () => Array.from({ length: 51 }, () => ({ detail: 'x' }))),
      built('from', () => [{ detail: 'a link', onFrom: true }]),
    ], visit(), ['from', 'fine', 'throws', 'promise', 'garbage', 'extra', 'many']);
    expect(r.hits).toEqual([{ check: 'from', detail: 'a link', onFrom: true }, { check: 'fine', detail: 'one' }]);
    expect(r.problems).toEqual([
      'check throws: bad selector',
      'check promise answered a promise: a UI check answers at once',
      expect.stringMatching(/^check garbage answered a result whose detail is not 1-1000/),
      expect.stringMatching(/^check extra answered a result with a field other than detail and onFrom: rule/),
      'check many answered more than 50 results',
    ]);
  });

  it('gives each check its own copy of the visit', () => {
    const v = visit({ consoleErrors: ['boom'] });
    checkThrough([built('mutates', (x) => { x.observation.consoleErrors.length = 0; return []; })], v, ['mutates']);
    expect(v.observation.consoleErrors).toEqual(['boom']);
  });
});
