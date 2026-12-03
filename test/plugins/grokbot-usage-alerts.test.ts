// The Grok Bot routine sends usage alerts (issue #3023, part 8): a `usage_alert.raised` is posted with its rule, severity,
// subject and numbers, and its words; one raised in its rule's quiet hours (`quiet`) is not posted. A cleared alert is not
// posted: alerts are silent when nothing is new. A loopback receiver.
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { DomainEvent } from '../../src/domain/types.ts';
import { createGrokBotNotifier } from '../../src/plugins/notifier/grokbot-routine/notifier.ts';
import { waitFor } from '../support/wait.ts';

let server: Server | undefined;
afterEach(async () => {
  const s = server;
  if (s) await new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); });
  server = undefined;
});

async function receiver(): Promise<{ url: string; hits: Record<string, unknown>[] }> {
  const hits: Record<string, unknown>[] = [];
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => { hits.push(JSON.parse(raw) as Record<string, unknown>); res.end(); });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/routine`, hits };
}

const raised = (id: string, extra: Record<string, unknown> = {}): DomainEvent => ({
  seq: 1, schemaVersion: 1, id, type: 'usage_alert.raised', at: '2026-12-02T23:00:00.000Z', jobId: 'j1',
  data: {
    alertId: `a-${id}`, rule: 'runaway-calls', kind: 'runaway', severity: 'warning', metric: 'calls', windowMinutes: 10, action: 'notify',
    subject: 'job:j1', period: '', threshold: 200, used: 250, cap: 200, unit: 'calls', repo: 'acme/app', text: 'The job made 250 model calls in 10 minutes.', ...extra,
  },
} as unknown as DomainEvent);

describe('Grok Bot routine: usage alerts', () => {
  it('posts a raised alert, but not one raised in quiet hours, nor a cleared one', async () => {
    const r = await receiver();
    const listeners: ((e: DomainEvent) => void)[] = [];
    const n = createGrokBotNotifier({ name: 'grok-bot', routine: () => ({ url: r.url, key: 'k' }), logger: { info: () => undefined, warn: () => undefined }, clock: { now: () => new Date() }, baseMs: 10 });
    n.start({ subscribe: (l) => { listeners.push(l); return () => undefined; }, job: () => undefined, question: () => undefined, waitingOnHuman: () => [], answerUrl: () => '' });
    const send = (e: DomainEvent) => { for (const l of listeners) l(e); };
    send(raised('e1', { quiet: true }));
    send({ seq: 2, schemaVersion: 1, id: 'e2', type: 'usage_alert.cleared', at: '2026-12-02T23:05:00.000Z', jobId: 'j1', data: { alertId: 'a-e1', rule: 'runaway-calls', subject: 'job:j1', why: 'under' } } as unknown as DomainEvent);
    send(raised('e3'));
    await waitFor(() => r.hits.length >= 1, { what: 'one post' });
    await n.stop();
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0]).toEqual(expect.objectContaining({
      source: 'hopper', kind: 'usage_alert.raised', jobId: 'j1', alertId: 'a-e3', rule: 'runaway-calls', alertKind: 'runaway', severity: 'warning',
      subject: 'job:j1', repo: 'acme/app', used: 250, cap: 200, unit: 'calls', action: 'notify', text: 'The job made 250 model calls in 10 minutes.',
    }));
  });

  it('posts a quiet alert when its quiet hours end (part 13)', async () => {
    const r = await receiver();
    const listeners: ((e: DomainEvent) => void)[] = [];
    const n = createGrokBotNotifier({ name: 'grok-bot', routine: () => ({ url: r.url, key: 'k' }), logger: { info: () => undefined, warn: () => undefined }, clock: { now: () => new Date() }, baseMs: 10 });
    n.start({ subscribe: (l) => { listeners.push(l); return () => undefined; }, job: () => undefined, question: () => undefined, waitingOnHuman: () => [], answerUrl: () => '' });
    const ended = { ...raised('e4', { raisedAt: '2026-12-02T23:00:00.000Z' }), type: 'usage_alert.quiet_ended' } as DomainEvent;
    for (const l of listeners) l(ended);
    await waitFor(() => r.hits.length >= 1, { what: 'one post' });
    await n.stop();
    expect(r.hits[0]).toEqual(expect.objectContaining({ kind: 'usage_alert.quiet_ended', alertId: 'a-e4', alertKind: 'runaway', raisedAt: '2026-12-02T23:00:00.000Z', used: 250 }));
  });
});
