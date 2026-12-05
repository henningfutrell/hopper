// Issue #3294 part 6: the Signal format role on the one plugin model. The nine Signal formats are bundled plugins, the
// instances a plugins config with no `signalFormats` section has; an instance added or removed through the plugins edit
// applies at once, with no restart. A signature check fails closed: one that throws or answers anything but `true` does not
// hold. A read that throws, answers a promise or answers out of bounds is an error (400), never a kept Signal.
import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SignalFormatPlugin } from '../../src/domain/plugin-signal-formats.ts';
import { SIGNAL_FORMATS } from '../../src/domain/signal-formats.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { signedWebhookPlugin } from '../../src/plugins/job-source/signed-webhook/index.ts';
import { createPluginHost, type PluginHost } from '../../src/plugins/index.ts';
import { PLUGINS } from '../../src/plugins/plugins-config.ts';
import type { PluginDefinition } from '../../src/plugins/sdk.ts';
import type { Built } from '../../src/plugins/source-slots.ts';
import { formatThrough } from '../../src/plugins/signal-format-slot.ts';
import { useTempConfig } from '../support/config.ts';
import { fakeKit, fixedClock, useTempDirs } from './support.ts';

const temp = useTempDirs();
const records = useTempConfig();
let host: PluginHost | undefined;
afterEach(() => { host?.stop(); host = undefined; });

/** A format of the admin's: a token in `x-alert-token`, a body `{ ref, summary }`. */
const plainAlert: PluginDefinition<'signal-format'> = {
  id: 'plain-alert', role: 'signal-format', describe: 'plain alerts',
  async detect() { return { status: 'available' }; },
  create(ctx) {
    return {
      name: ctx.instanceName, header: 'x-alert-token', secretFrom: 'hopper',
      signed: (secret, _body, token) => token === secret,
      read: (json) => {
        const j = json as { ref?: string; summary?: string };
        return j.ref ? { delivery: { id: j.ref, title: j.summary ?? 'an alert', body: '', links: [], labels: ['plain'] } } : { error: 'ref: missing' };
      },
    };
  },
};
const brokenFormat: PluginDefinition<'signal-format'> = { ...plainAlert, id: 'broken-format', create() { throw new Error('no schema file'); } };
const badHeader: PluginDefinition<'signal-format'> = { ...plainAlert, id: 'bad-header', create: (ctx, o) => ({ ...plainAlert.create(ctx, o) as SignalFormatPlugin, header: 'X Alert' }) };

function start(file?: object) {
  const dir = temp();
  const config = records();
  if (file !== undefined) config.set(PLUGINS, file);
  host = createPluginHost({
    pluginDir: join(dir, 'plugins'), config, dataDir: dir, clock: fixedClock, logger: { info() {}, warn() {} }, kit: fakeKit(),
    builtins: [...BUILTIN_PLUGINS, plainAlert, brokenFormat, badHeader], defaultExecutors: [{ name: 'test', plugin: 'test' }], intervalMs: 30,
  });
  return host;
}

const hex = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest('hex');
const format = (h: PluginHost, name: string): SignalFormatPlugin => {
  const f = h.signalFormat(name);
  if ('problem' in f) throw new Error(f.problem);
  return f;
};

describe('the Signal format role (issue #3294 part 6)', () => {
  it('is a role whose default is the nine bundled formats, each named after its format', async () => {
    const h = start();
    await h.start();
    const r = h.report();
    expect(r.roles).toContain('signal-format');
    expect(r.signalFormats.instances.map((i) => [i.instance.name, i.instance.plugin, i.active])).toEqual(SIGNAL_FORMATS.map((f) => [f, f, f]));
    for (const f of SIGNAL_FORMATS) expect(r.plugins.find((p) => p.id === f)).toMatchObject({ role: 'signal-format', builtin: true });
    const sentry = format(h, 'sentry'), body = '{"a":1}';
    expect(sentry).toMatchObject({ name: 'sentry', header: 'sentry-hook-signature', secretFrom: 'provider' });
    expect(sentry.signed('s', Buffer.from(body), hex('s', body))).toBe(true);
    expect(format(h, 'hopper').read({ id: 'a', title: 'T' }, {})).toMatchObject({ delivery: { id: 'a', title: 'T' } });
    expect(format(h, 'teams').acknowledge).toBeTypeOf('function');
  });

  it('an instance added through the plugins edit runs at once; one removed stops; none configured is a problem', async () => {
    const h = start({ version: 1, signalFormats: [] });
    await h.start();
    expect(h.report().signalFormats).toEqual({ instances: [] });
    expect(h.signalFormat('sentry')).toEqual({ problem: 'the Signal format sentry is no Signal format of the plugins config' });

    expect((await h.edit({ action: 'add', role: 'signal-format', plugin: 'plain-alert', name: 'plain', version: h.report().config.version })).ok).toBe(true);
    const plain = format(h, 'plain');
    expect(plain.signed('tok', Buffer.from('{}'), 'tok')).toBe(true);
    expect(plain.read({ ref: 'r1', summary: 'Disk full' }, {})).toMatchObject({ delivery: { id: 'r1', title: 'Disk full', labels: ['plain'] } });
    expect((await h.edit({ action: 'remove', role: 'signal-format', name: 'plain', version: h.report().config.version })).ok).toBe(true);
    expect(h.signalFormat('plain')).toMatchObject({ problem: expect.any(String) });
  });

  it('swaps a bundled format for the admin\'s under its name, and shows one that cannot run with its reason', async () => {
    const h = start({ version: 1, signalFormats: [{ name: 'sentry', plugin: 'plain-alert' }, { name: 'broken', plugin: 'broken-format' }, { name: 'bad', plugin: 'bad-header' }] });
    await h.start();
    expect(format(h, 'sentry').header).toBe('x-alert-token');
    const [, broken, bad] = h.report().signalFormats.instances;
    expect(broken).toMatchObject({ active: null, reason: expect.stringContaining('no schema file') });
    expect(bad).toMatchObject({ active: null, reason: expect.stringContaining('header') });
    expect(h.signalFormat('broken')).toEqual({ problem: expect.stringMatching(/^the Signal format broken cannot run: .*no schema file/) });
  });
});

describe('a delivery through a Signal format', () => {
  const built = (name: string, f: Partial<SignalFormatPlugin>): Built<SignalFormatPlugin> => ({
    spec: { name, plugin: 'p' }, detection: { status: 'available' }, plugin: 'p',
    instance: { name, header: 'x-token', secretFrom: 'hopper', signed: () => true, read: () => ({ skip: 'nothing' }), ...f },
  });
  const use = (b: Built<SignalFormatPlugin>): SignalFormatPlugin => {
    const f = formatThrough([b], b.spec.name);
    if ('problem' in f) throw new Error(f.problem);
    return f;
  };

  it('fails closed: a signature check that throws, answers a promise or anything but true does not hold', () => {
    expect(use(built('throws', { signed: () => { throw new Error('bad'); } })).signed('s', Buffer.from(''), 'x')).toBe(false);
    expect(use(built('promise', { signed: (() => Promise.resolve(true)) as never })).signed('s', Buffer.from(''), 'x')).toBe(false);
    expect(use(built('truthy', { signed: (() => 'yes') as never })).signed('s', Buffer.from(''), 'x')).toBe(false);
    expect(use(built('fine', {})).signed('s', Buffer.from(''), 'x')).toBe(true);
  });

  it('a read that throws, answers a promise or answers out of bounds is an error, never a delivery', () => {
    const read = (f: SignalFormatPlugin['read']) => use(built('f', { read: f })).read({}, {});
    expect(read(() => { throw new Error('boom'); })).toEqual({ error: 'the Signal format f could not read the delivery: boom' });
    expect(read((() => Promise.resolve({ skip: 'x' })) as never)).toEqual({ error: 'the Signal format f answered a promise: a Signal format answers at once' });
    expect(read((() => ({ delivery: { id: 'has space', title: 'T' } })) as never)).toMatchObject({ error: expect.stringMatching(/^the Signal format f answered a delivery out of bounds: /) });
    expect(read((() => ({ skip: '' })) as never)).toMatchObject({ error: expect.stringMatching(/^the Signal format f answered /) });
    expect(read((() => ({ answer: { big: 'x'.repeat(20_000) } })) as never)).toMatchObject({ error: expect.stringMatching(/^the Signal format f answered /) });
    expect(read((() => ({ nope: 1 })) as never)).toMatchObject({ error: expect.stringMatching(/^the Signal format f answered /) });
    expect(read(() => ({ delivery: { id: 'a', title: 'T', body: '', links: [], labels: [] } }))).toEqual({ delivery: { id: 'a', title: 'T', body: '', links: [], labels: [] } });
    expect(read(() => ({ answer: { challenge: 'c' } }))).toEqual({ answer: { challenge: 'c' } });
  });

  it('an acknowledgement that throws or is no object is left out', () => {
    expect(use(built('t', { acknowledge: () => { throw new Error('x'); } })).acknowledge?.({ replayed: false })).toBeUndefined();
    expect(use(built('n', { acknowledge: (() => 'text') as never })).acknowledge?.({ replayed: false })).toBeUndefined();
    expect(use(built('ok', { acknowledge: () => ({ text: 'kept' }) })).acknowledge?.({ replayed: false })).toEqual({ text: 'kept' });
    expect(use(built('none', {})).acknowledge).toBeUndefined();
  });
});

describe('a signed-webhook job source\'s format', () => {
  it('names any Signal format instance, by its name in the plugins config; the hopper\'s own by default', () => {
    const schema = signedWebhookPlugin().options!(z as never) as unknown as z.ZodType<{ format: string }>;
    expect(schema.parse({}).format).toBe('hopper');
    expect(schema.parse({ format: 'plain-alerts' }).format).toBe('plain-alerts');
    expect(schema.safeParse({ format: 'no spaces' }).success).toBe(false);
  });
});
