// Issue #3294 part 2: a Signal format the behavior taxonomy leaves out is off. A signed webhook of that format takes no
// delivery: its signature is checked first, then it is refused with 403, and no Signal is kept.
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signalFormat } from '../../src/domain/signal-formats.ts';
import { createSignalWebhooks } from '../../src/users/signal-webhooks.ts';
import type { SourceStatus } from '../../src/domain/sources.ts';

const SECRET = 'a-signing-secret';
const body = Buffer.from(JSON.stringify({ id: 'd1', title: 'Disk full', body: 'The disk is full.' }));
const signature = `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;

function webhooks(on: readonly string[]) {
  const kept: unknown[] = [];
  const w = createSignalWebhooks({
    system: { open: () => SECRET, meta: () => undefined, keep: () => ({ ok: true }), drop: () => undefined, problem: () => undefined } as never,
    store: { signals: { record: (d: unknown) => { kept.push(d); return { signal: { id: 'sig_1', key: 'k' }, replayed: false }; } }, settings: { getWaitingRoom: () => undefined, getSignalRules: () => undefined } } as never,
    sources: () => [{ name: 'alerts', kind: 'signed-webhook', detail: { format: 'hopper' } } as unknown as SourceStatus],
    clock: { now: () => new Date('2026-12-05T10:00:00.000Z') },
    format: (name) => ({ ...signalFormat(name as 'hopper'), name }),
    formatsOn: () => on,
  });
  return { w, kept };
}

describe('a signed webhook whose Signal format is off in the behavior taxonomy', () => {
  it('is refused with 403 after its signature holds, and keeps no Signal', () => {
    const { w, kept } = webhooks(['sentry']);
    expect(w.receive('alerts', { 'x-hopper-signature-256': signature }, body)).toEqual({ kind: 'taken', status: 403, body: { error: 'the hopper Signal format is off in the behavior taxonomy' } });
    expect(kept).toEqual([]);
    expect(w.receive('alerts', { 'x-hopper-signature-256': 'sha256=00' }, body)).toMatchObject({ kind: 'refused' });
  });

  it('takes the delivery while the format is on', () => {
    const { w, kept } = webhooks(['hopper']);
    expect(w.receive('alerts', { 'x-hopper-signature-256': signature }, body)).toMatchObject({ kind: 'taken', status: 202 });
    expect(kept).toHaveLength(1);
  });
});
