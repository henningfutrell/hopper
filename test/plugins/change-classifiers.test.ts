// Issue #3294 part 7: the change kinds on the one plugin model. The classification of a pull request's change is a plugin of
// the `change-classifier` role; the bundled `change-kinds` plugin is the built-in classification, the instance a plugins
// config with no `changeClassifiers` section has. A change rule's `classifier` names the instance that classifies its pull
// requests. The core guards each answer and fails closed: a classifier that is not there, cannot run, throws, answers a
// promise or a kind it does not know classifies the change as `sensitive`, never lighter than what was proved.
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyChange, DEFAULT_CHANGE_RULE, ruleKey, type ChangeRule } from '../../src/domain/change-kinds.ts';
import {
  classifierFor, classifierName, DEFAULT_CHANGE_CLASSIFIER, guardClassifier, type ChangeClassifier,
} from '../../src/domain/plugin-change-classifiers.ts';
import { changeRulePatch } from '../../src/http/ui/yolo-mode.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { createPluginHost, type PluginHost } from '../../src/plugins/index.ts';
import { PLUGINS } from '../../src/plugins/plugins-config.ts';
import type { PluginDefinition } from '../../src/plugins/sdk.ts';
import { useTempConfig } from '../support/config.ts';
import { fakeKit, fixedClock, useTempDirs } from './support.ts';

const temp = useTempDirs();
const records = useTempConfig();
let host: PluginHost | undefined;
afterEach(() => { host?.stop(); host = undefined; });

/** A classifier of the admin's: every change under `ui/` is low risk, any other is code. It reads no lines. */
const uiLowRisk: PluginDefinition<'change-classifier'> = {
  id: 'ui-low-risk', role: 'change-classifier', describe: 'ui/ is low risk',
  async detect() { return { status: 'available' }; },
  create() {
    return {
      contentNeeded: () => [],
      classify: (_rule, files) => (files.every((f) => f.startsWith('ui/')) ? { kind: 'low_risk', why: ['all under ui/'] } : { kind: 'code', why: ['not only ui/'] }),
    };
  },
};
const brokenClassifier: PluginDefinition<'change-classifier'> = { ...uiLowRisk, id: 'broken-classifier', create() { throw new Error('no rules file'); } };

function start(file?: object) {
  const dir = temp();
  const config = records();
  if (file !== undefined) config.set(PLUGINS, file);
  host = createPluginHost({
    pluginDir: join(dir, 'plugins'), config, dataDir: dir, clock: fixedClock, logger: { info() {}, warn() {} }, kit: fakeKit(),
    builtins: [...BUILTIN_PLUGINS, uiLowRisk, brokenClassifier], defaultExecutors: [{ name: 'test', plugin: 'test' }], intervalMs: 30,
  });
  return host;
}

const rule = DEFAULT_CHANGE_RULE;

describe('the change classifier role (issue #3294 part 7)', () => {
  it('is a role whose default is the bundled change-kinds plugin, which classifies as the built-in rule does', async () => {
    const h = start();
    await h.start();
    const r = h.report();
    expect(r.roles).toContain('change-classifier');
    expect(r.changeClassifiers.instances.map((i) => [i.instance.name, i.instance.plugin, i.active])).toEqual([['change-kinds', 'change-kinds', 'change-kinds']]);
    expect(r.plugins.find((p) => p.id === 'change-kinds')).toMatchObject({ role: 'change-classifier', builtin: true });
    const c = h.changeClassifier(DEFAULT_CHANGE_CLASSIFIER);
    const files = ['README.md', 'src/c.ts'];
    expect(c.contentNeeded(rule, files)).toEqual(['src/c.ts']);
    expect(c.classify(rule, files, { 'src/c.ts': ['// a note'] })).toEqual(classifyChange(rule, files, { 'src/c.ts': ['// a note'] }));
    expect(c.classify(rule, ['src/auth/a.ts'], {})).toMatchObject({ kind: 'sensitive' });
  });

  it('an instance added through the plugins edit classifies at once; one removed fails closed', async () => {
    const h = start({ version: 1, changeClassifiers: [{ name: 'change-kinds', plugin: 'change-kinds' }] });
    await h.start();
    expect((await h.edit({ action: 'add', role: 'change-classifier', plugin: 'ui-low-risk', name: 'ui', version: h.report().config.version })).ok).toBe(true);
    const mine: ChangeRule = { ...rule, classifier: 'ui' };
    expect(h.changeClassifier('ui').classify(mine, ['ui/a.tsx'], {})).toEqual({ kind: 'low_risk', why: ['all under ui/'], rule: ruleKey(mine) });
    expect((await h.edit({ action: 'remove', role: 'change-classifier', name: 'ui', version: h.report().config.version })).ok).toBe(true);
    const gone = h.changeClassifier('ui').classify(mine, ['ui/a.tsx'], {});
    expect(gone).toMatchObject({ kind: 'sensitive', why: ['the change classifier ui is no change classifier of the plugins config'] });
  });

  it('shows one that cannot run with its reason, and it classifies as sensitive', async () => {
    const h = start({ version: 1, changeClassifiers: [{ name: 'change-kinds', plugin: 'change-kinds' }, { name: 'broken', plugin: 'broken-classifier' }] });
    await h.start();
    expect(h.report().changeClassifiers.instances[1]).toMatchObject({ active: null, reason: expect.stringContaining('no rules file') });
    expect(h.changeClassifier('broken').classify({ ...rule, classifier: 'broken' }, ['README.md'], {})).toMatchObject({ kind: 'sensitive', why: [expect.stringMatching(/^the change classifier broken cannot run: .*no rules file/)] });
  });

  it('with no change classifier at all (the role off), a change is sensitive', async () => {
    const h = start({ version: 1, changeClassifiers: [] });
    await h.start();
    expect(h.report().changeClassifiers).toEqual({ instances: [] });
    expect(h.changeClassifier(DEFAULT_CHANGE_CLASSIFIER).classify(rule, ['README.md'], {})).toMatchObject({ kind: 'sensitive' });
  });
});

describe('a change rule names its classifier', () => {
  it('absent: the bundled change-kinds; a name changes the rule key, so a pull request is classified again', () => {
    expect(classifierName(rule)).toBe('change-kinds');
    expect(classifierName({ ...rule, classifier: 'ui' })).toBe('ui');
    expect(ruleKey({ ...rule, classifier: 'ui' })).not.toBe(ruleKey(rule));
  });

  it('an admin names it in the change rules: an instance name', () => {
    expect(changeRulePatch.safeParse({ classifier: 'ui-low-risk' }).success).toBe(true);
    expect(changeRulePatch.safeParse({ classifier: 'no spaces' }).success).toBe(false);
    expect(changeRulePatch.safeParse({ classifier: '' }).success).toBe(false);
  });

  it('with no plugin host (a test of a source alone): the built-in classification, and any other name fails closed', () => {
    expect(classifierFor(undefined, rule).classify(rule, ['README.md'], {})).toMatchObject({ kind: 'docs' });
    const other = { ...rule, classifier: 'ui' };
    expect(classifierFor(undefined, other).classify(other, ['README.md'], {})).toMatchObject({ kind: 'sensitive' });
  });
});

describe('a classification through a change classifier', () => {
  const guarded = (c: Partial<ChangeClassifier>) => guardClassifier('mine', { contentNeeded: () => [], classify: () => ({ kind: 'docs', why: [] }), ...c });
  const kind = (c: Partial<ChangeClassifier>, r: ChangeRule = rule) => guarded(c).classify(r, ['a.ts'], {});

  it('fails closed: a throw, a promise, no answer or a kind it does not know is sensitive, with why', () => {
    expect(kind({ classify: () => { throw new Error('boom'); } })).toEqual({ kind: 'sensitive', why: ['the change classifier mine failed: boom'], rule: ruleKey(rule) });
    expect(kind({ classify: (() => Promise.resolve({ kind: 'docs', why: [] })) as never })).toMatchObject({ kind: 'sensitive', why: ['the change classifier mine answered a promise: a change classifier answers at once'] });
    expect(kind({ classify: () => undefined })).toMatchObject({ kind: 'sensitive', why: [expect.stringContaining('no kind')] });
    expect(kind({ classify: (() => ({ kind: 'harmless', why: [] })) as never })).toMatchObject({ kind: 'sensitive', why: [expect.stringContaining('harmless')] });
    expect(kind({ classify: (() => ({ kind: 'docs', why: 'one' })) as never })).toMatchObject({ kind: 'sensitive' });
  });

  it('no files: no kind, and the classifier is not asked', () => {
    let asked = 0;
    expect(guarded({ classify: () => { asked += 1; return { kind: 'docs', why: [] }; } }).classify(rule, [], {})).toBeUndefined();
    expect(asked).toBe(0);
  });

  it('bounds why: at most five reasons, each at most 300 characters', () => {
    const c = kind({ classify: () => ({ kind: 'tests', why: Array.from({ length: 9 }, (_, i) => `${i}${'x'.repeat(400)}`) }) });
    expect(c?.kind).toBe('tests');
    expect(c?.why).toHaveLength(5);
    expect(c?.why.every((w) => w.length <= 300)).toBe(true);
  });

  it('a kind the behavior taxonomy leaves out is code', () => {
    expect(kind({ classify: () => ({ kind: 'docs', why: ['README.md'] }) }, { ...rule, off: ['docs'] })).toMatchObject({ kind: 'code', why: ['README.md; docs is off in the behavior taxonomy'] });
  });

  it('the content it needs: only files of the change; a throw or no list reads every file', () => {
    const files = ['a.ts', 'b.ts'];
    expect(guarded({ contentNeeded: () => ['b.ts', 'secret/elsewhere'] }).contentNeeded(rule, files)).toEqual(['b.ts']);
    expect(guarded({ contentNeeded: () => { throw new Error('x'); } }).contentNeeded(rule, files)).toEqual(files);
    expect(guarded({ contentNeeded: (() => 'a.ts') as never }).contentNeeded(rule, files)).toEqual(files);
  });
});
