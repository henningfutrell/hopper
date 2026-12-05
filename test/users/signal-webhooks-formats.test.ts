// Issue #3294 part 6: a signed webhook's format is a `signal-format` plugin instance, by its name in the plugins config. A
// format of the admin's takes deliveries as a bundled one does; a source whose format the plugins config does not hold, or
// that cannot run, takes no delivery (503) and its view says why.
import { describe, expect, it } from 'vitest';
import type { SignalFormatPlugin } from '../../src/domain/plugin-signal-formats.ts';
import type { SourceStatus } from '../../src/domain/sources.ts';
import { createSignalWebhooks } from '../../src/users/signal-webhooks.ts';

const SECRET = 'a-signing-secret';

const plain: SignalFormatPlugin = {
  name: 'plain', header: 'x-alert-token', secretFrom: 'hopper',
  signed: (secret, _body, token) => token === secret,
  read: (json) => ({ delivery: { id: String((json as { ref: string }).ref), title: 'Disk full', body: '', links: [], labels: [] } }),
};

function webhooks(format: string, on: readonly string[] = ['hopper']) {
  const kept: unknown[] = [];
  const w = createSignalWebhooks({
    system: { open: () => SECRET, meta: () => undefined, keep: () => ({ ok: true }), drop: () => undefined, problem: () => undefined } as never,
    store: { signals: { record: (d: unknown) => { kept.push(d); return { signal: { id: 'sig_1', key: 'k' }, replayed: false }; } }, settings: { getWaitingRoom: () => undefined, getSignalRules: () => undefined } } as never,
    sources: () => [{ name: 'alerts', kind: 'signed-webhook', detail: { format } } as unknown as SourceStatus],
    clock: { now: () => new Date('2026-12-05T10:00:00.000Z') },
    format: (name) => (name === 'plain' ? plain : name === 'broken' ? { problem: 'the Signal format broken cannot run: no schema file' } : { problem: `the Signal format ${name} is no Signal format of the plugins config` }),
    formatsOn: () => on,
  });
  return { w, kept };
}

describe('a signed webhook of a Signal format plugin (issue #3294 part 6)', () => {
  it('takes a delivery through a format of the admin\'s; the taxonomy does not turn it off', () => {
    const { w, kept } = webhooks('plain', []);
    const body = Buffer.from(JSON.stringify({ ref: 'r1' }));
    expect(w.view().webhooks).toEqual([expect.objectContaining({ source: 'alerts', format: 'plain', header: 'x-alert-token', secretFrom: 'hopper' })]);
    expect(w.receive('alerts', { 'x-alert-token': 'wrong' }, body)).toMatchObject({ kind: 'refused' });
    expect(w.receive('alerts', { 'x-alert-token': SECRET }, body)).toMatchObject({ kind: 'taken', status: 202 });
    expect(kept).toHaveLength(1);
  });

  it('a format the plugins config does not hold, or that cannot run, takes no delivery and says why', () => {
    for (const name of ['gone', 'broken']) {
      const { w, kept } = webhooks(name);
      expect(w.view().webhooks[0]).toMatchObject({ format: name, header: '', problem: expect.stringContaining(`the Signal format ${name}`) });
      expect(w.receive('alerts', { 'x-alert-token': SECRET }, Buffer.from('{}'))).toEqual({ kind: 'taken', status: 503, body: { error: `the Signal format ${name} of this webhook cannot run` } });
      expect(kept).toEqual([]);
    }
  });
});
