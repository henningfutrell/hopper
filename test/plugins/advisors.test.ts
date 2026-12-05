// Issue #3293: the advisor role on the one plugin model. The built-in `designer` is the one advisor by default; an instance
// added or removed through the plugins edit applies at once, with no restart. An advisor fails open: one that cannot run,
// throws, answers out of bounds or hangs gives no finding and a problem to log, and the others answer on.
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Advisor, AdvisorPersona, AdvisorSubject } from '../../src/domain/plugin-advisors.ts';
import type { UiObservation } from '../../src/domain/ui-audit-graph.ts';
import { askThrough } from '../../src/plugins/advisor-slot.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { createPluginHost, type PluginHost } from '../../src/plugins/index.ts';
import { PLUGINS } from '../../src/plugins/plugins-config.ts';
import type { PluginDefinition } from '../../src/plugins/sdk.ts';
import type { Built } from '../../src/plugins/source-slots.ts';
import { useTempConfig } from '../support/config.ts';
import { fakeKit, fixedClock, useTempDirs } from './support.ts';

const temp = useTempDirs();
const records = useTempConfig();
let host: PluginHost | undefined;
afterEach(() => { host?.stop(); host = undefined; });

const persona: AdvisorPersona = { title: 'Security reviewer', focus: 'security', summary: 'Looks for forms that send a secret in the clear.', references: [], profile: ['no password over http'] };
const finding = { rule: 'http-password', problem: 'A password field on an http page.', why: 'The password travels in the clear.', alternative: 'Serve the page over https.' };
/** An advisor that finds one thing on every page. */
const oneThing: PluginDefinition<'advisor'> = {
  id: 'one-thing', role: 'advisor', describe: 'finds one thing on every page',
  async detect() { return { status: 'available' }; },
  create(ctx) { return { name: ctx.instanceName, persona, async review() { return { findings: [finding] }; } }; },
};
const brokenAdvisor: PluginDefinition<'advisor'> = { ...oneThing, id: 'broken-advisor', create() { throw new Error('no model'); } };

function start(file?: object) {
  const dir = temp();
  const config = records();
  if (file !== undefined) config.set(PLUGINS, file);
  host = createPluginHost({
    pluginDir: join(dir, 'plugins'), config, dataDir: dir, clock: fixedClock, logger: { info() {}, warn() {} }, kit: fakeKit(),
    builtins: [...BUILTIN_PLUGINS, oneThing, brokenAdvisor], defaultExecutors: [{ name: 'test', plugin: 'test' }], intervalMs: 30,
  });
  return host;
}

const BASE = 'https://app.example.test';
const page = (over: Partial<UiObservation> = {}): UiObservation => ({
  url: `${BASE}/jobs`, status: 200, title: 'Jobs', loadMs: 5, elements: [], consoleErrors: [], failedRequests: [], overflowX: false, a11y: [], ...over,
});
const subject = (over: Partial<UiObservation> = {}): AdvisorSubject => ({ kind: 'ui-state', target: 'app', route: '/jobs', observation: page(over) });
const yellow = subject({ colors: ['#ffd400', '#111111'] });

describe('the advisor role (issue #3293)', () => {
  it('is a role whose default is the built-in designer, with its persona in the report', async () => {
    const h = start();
    await h.start();
    const r = h.report();
    expect(r.roles).toContain('advisor');
    expect(r.advisors.instances).toEqual([expect.objectContaining({ instance: { name: 'designer', plugin: 'designer' }, active: 'designer' })]);
    expect(r.plugins.find((p) => p.id === 'designer')).toMatchObject({ role: 'advisor', builtin: true });
    const pass = await h.askAdvisors(yellow);
    expect(pass.problems).toEqual([]);
    expect(pass.answers).toEqual([expect.objectContaining({ advisor: 'designer', persona: expect.objectContaining({ focus: 'design' }) })]);
    expect(pass.answers[0]!.findings.map((f) => f.rule)).toContain('avoid-colors');
  });

  it('an instance added through the plugins edit answers at once; one removed stops; none configured gives no answer', async () => {
    const h = start({ version: 1, advisors: [] });
    await h.start();
    expect(h.report().advisors).toEqual({ instances: [] });
    expect(await h.askAdvisors(yellow)).toEqual({ answers: [], problems: [] });

    expect((await h.edit({ action: 'add', role: 'advisor', plugin: 'one-thing', name: 'security', version: h.report().config.version })).ok).toBe(true);
    expect((await h.askAdvisors(yellow)).answers).toEqual([{ advisor: 'security', persona, findings: [finding] }]);
    expect((await h.edit({ action: 'remove', role: 'advisor', name: 'security', version: h.report().config.version })).ok).toBe(true);
    expect((await h.askAdvisors(yellow)).answers).toEqual([]);
  });

  it('asks only the instances a target names; one that cannot run is shown and does not stop the others', async () => {
    const h = start({ version: 1, advisors: [{ name: 'designer', plugin: 'designer' }, { name: 'broken', plugin: 'broken-advisor' }, { name: 'security', plugin: 'one-thing' }] });
    await h.start();
    expect(h.report().advisors.instances[1]).toMatchObject({ active: null, reason: expect.stringContaining('no model') });
    const all = await h.askAdvisors(yellow);
    expect(all.answers.map((a) => a.advisor)).toEqual(['designer', 'security']);
    expect(all.problems).toEqual([]);
    expect((await h.askAdvisors(yellow, ['security'])).answers.map((a) => a.advisor)).toEqual(['security']);
    expect(await h.askAdvisors(yellow, ['broken'])).toEqual({ answers: [], problems: [expect.stringMatching(/^advisor broken cannot run: .*no model/)] });
  });
});

describe('a pass through the advisors', () => {
  const built = (name: string, a: Partial<Advisor>): Built<Advisor> => ({
    spec: { name, plugin: 'p' }, detection: { status: 'available' }, plugin: 'p', instance: { name, persona, review: async () => ({ findings: [finding] }), ...a },
  });

  it('skips an advisor that throws, answers out of bounds, has no persona within bounds, or hangs, and says why', async () => {
    const pass = await askThrough([
      built('throws', { review: async () => { throw new Error('model down'); } }),
      built('garbage', { review: async () => ({ findings: [{ rule: 'x' }] }) as never }),
      built('no-persona', { persona: { title: '' } as never }),
      built('hangs', { review: () => new Promise(() => {}) }),
      built('fine', {}),
    ], subject(), undefined, 50);
    expect(pass.answers.map((a) => a.advisor)).toEqual(['fine']);
    expect(pass.problems).toEqual([
      expect.stringMatching(/^advisor throws: model down/),
      expect.stringMatching(/^advisor garbage answered no advisor review/),
      expect.stringMatching(/^advisor no-persona has no advisor persona/),
      expect.stringMatching(/^advisor hangs did not answer/),
    ]);
  });

  it('gives an advisor only the subjects it reviews, and drops one with nothing to say', async () => {
    const pass = await askThrough([built('none', { subjects: [] }), built('quiet', { review: async () => ({ findings: [] }) })], subject());
    expect(pass).toEqual({ answers: [], problems: [] });
  });
});
