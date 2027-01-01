import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bootstrapIntegrations,
  createWorkEngine,
  DELIVERY_HEADER,
  EVENT_HEADER,
  parseIntegrationConfig,
  SIGNATURE_HEADER,
  verifySignature,
  type DeliveryOutcome,
  type NormalizedEvent,
  type WorkEnginePlugin,
} from '../src/index.ts';
import { deadUrl, startReceiver, type Receiver } from './receiver.ts';
import { event, manifest, workItem } from './support.ts';

const SECRET = 'not-a-real-signing-secret-0123456789';
const resolveSecret = (name: string): string | undefined => (name === 'HOOK_SECRET' ? SECRET : undefined);
const fast = { max_attempts: 3, base_delay_ms: 1, max_delay_ms: 5 };

const receivers: Receiver[] = [];
afterEach(async () => {
  await Promise.all(receivers.splice(0).map((r) => r.close()));
  vi.restoreAllMocks();
});

async function receiver(statuses?: number[]): Promise<Receiver> {
  const r = await startReceiver(statuses);
  receivers.push(r);
  return r;
}

const hook = (id: string, url: string, over: Record<string, unknown> = {}) => ({
  id,
  kind: 'webhook',
  url,
  secret_name: 'HOOK_SECRET',
  retry: fast,
  subscriptions: [{ event_type: 'work_item.*' }],
  ...over,
});

function setUp(integrations: unknown[], plugins: Record<string, { plugin: WorkEnginePlugin; handler: (e: NormalizedEvent) => void }> = {}) {
  const engine = createWorkEngine();
  const outcomes: DeliveryOutcome[] = [];
  const config = parseIntegrationConfig({ version: 1, integrations }, resolveSecret);
  const running = bootstrapIntegrations(engine, config, { plugins, resolveSecret, onOutcome: (o) => outcomes.push(o) });
  return { engine, outcomes, running };
}

const submit = (key = 'note-1@1', over = {}) =>
  ({ kind: 'work_item', source: 'notes', source_kind: 'local', source_event_key: key, work_item: workItem({ private_tags: ['home'], ...over }) }) as const;

describe('engine webhooks', () => {
  it('POST a work state change signed with HMAC-SHA256 over the raw body, with a delivery id and its event type', async () => {
    const r = await receiver();
    const { engine, running } = setUp([hook('tower-hook', r.url)]);
    await engine.submitWork(submit());
    await running.idle();
    expect(r.received).toHaveLength(1);
    const [got] = r.received;
    expect(got!.headers[EVENT_HEADER]).toBe('work_item.created');
    expect(got!.headers['content-type']).toBe('application/json');
    expect(verifySignature(SECRET, got!.body, String(got!.headers[SIGNATURE_HEADER]))).toBe(true);
    expect(verifySignature('another-secret', got!.body, String(got!.headers[SIGNATURE_HEADER]))).toBe(false);
    expect(verifySignature(SECRET, `${got!.body} `, String(got!.headers[SIGNATURE_HEADER]))).toBe(false);
    const body = JSON.parse(got!.body) as { delivery_id: string; event: NormalizedEvent; work_item: Record<string, unknown> };
    expect(body.delivery_id).toBe(got!.headers[DELIVERY_HEADER]);
    expect(body.event).toMatchObject({ event_type: 'work_item.created', work_item_id: 'wi-1' });
    expect(body.work_item).toMatchObject({ id: 'wi-1', attribution: { owner_user: 'user-7', app: 'notes-app' } });
    expect(body.work_item).not.toHaveProperty('private_tags');
  });

  it('retries a 500, then takes the 200, with the same delivery id and signature', async () => {
    const r = await receiver([500, 200]);
    const { engine, outcomes, running } = setUp([hook('tower-hook', r.url)]);
    await engine.submitWork(submit());
    await running.idle();
    expect(r.received).toHaveLength(2);
    expect(r.received[1]!.headers[DELIVERY_HEADER]).toBe(r.received[0]!.headers[DELIVERY_HEADER]);
    expect(r.received[1]!.body).toBe(r.received[0]!.body);
    expect(outcomes).toEqual([expect.objectContaining({ target_id: 'tower-hook', ok: true, attempts: 2, status: 200 })]);
  });

  it('stops at its bounded attempts, and does not retry a 4xx that is not transient', async () => {
    const down = await receiver([503]);
    const refusing = await receiver([400]);
    const { engine, outcomes, running } = setUp([hook('down', down.url), hook('refusing', refusing.url)]);
    await engine.submitWork(submit());
    await running.idle();
    expect(down.received).toHaveLength(3);
    expect(refusing.received).toHaveLength(1);
    expect(outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target_id: 'down', ok: false, attempts: 3, status: 503 }),
        expect.objectContaining({ target_id: 'refusing', ok: false, attempts: 1, status: 400 }),
      ]),
    );
  });

  it('delivers only what the central config filters for', async () => {
    const r = await receiver();
    const { engine, running } = setUp([
      hook('tower-hook', r.url, { subscriptions: [{ event_type: 'work_item.updated', filter: { repo_or_goal: ['goal:weekly report'] } }] }),
    ]);
    await engine.submitWork(submit('a@1'));
    await engine.submitWork(submit('a@2', { title: 'v2' }));
    await engine.submitWork(submit('b@1', { id: 'wi-2', repo_or_goal: { type: 'goal', goal: 'other' } }));
    await engine.submitWork(submit('b@2', { id: 'wi-2', repo_or_goal: { type: 'goal', goal: 'other' } }));
    await running.idle();
    expect(r.received.map((x) => [x.headers[EVENT_HEADER], (JSON.parse(x.body) as { event: NormalizedEvent }).event.work_item_id])).toEqual([
      ['work_item.updated', 'wi-1'],
    ]);
  });

  it('sends no event that is no work state change, even to a subscription to every type', async () => {
    const r = await receiver();
    const { engine, running } = setUp([hook('tower-hook', r.url, { subscriptions: [{ event_type: '*' }] })]);
    await engine.submitWork({ kind: 'event', event: event({ event_type: 'job.started', source_event_key: 'j' }) });
    await engine.submitWork({ kind: 'event', event: event({ event_type: 'link.changed', source_event_key: 'l' }) });
    await running.idle();
    expect(r.received.map((x) => x.headers[EVENT_HEADER])).toEqual(['link.changed']);
  });

  it('an endpoint that is down holds up no other endpoint and no in-process subscriber', async () => {
    const up = await receiver();
    const seen: string[] = [];
    const plugin: WorkEnginePlugin = { manifest: manifest({ id: 'hopper', subscriptions: [] }) };
    const { engine, outcomes, running } = setUp(
      [
        { id: 'hopper', kind: 'plugin', subscriptions: [{ event_type: 'work_item.created' }] },
        hook('dead', await deadUrl()),
        hook('up', up.url),
      ],
      { hopper: { plugin, handler: (e) => void seen.push(e.event_type) } },
    );
    const result = await engine.submitWork(submit());
    expect(result).toMatchObject({ ok: true, dispatch: { delivered: 3, failures: [] } });
    expect(seen).toEqual(['work_item.created']);
    await running.idle();
    expect(up.received).toHaveLength(1);
    expect(outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target_id: 'dead', ok: false, attempts: 3, status: null }),
        expect.objectContaining({ target_id: 'up', ok: true }),
      ]),
    );
  });

  it('puts the signing secret in no log, outcome or error', async () => {
    const logged: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
    const failing = await receiver([500]);
    const { engine, outcomes, running } = setUp([hook('failing', failing.url), hook('dead', await deadUrl())]);
    await engine.submitWork(submit());
    await running.idle();
    expect(outcomes.map((o) => o.ok)).toEqual([false, false]);
    expect(JSON.stringify(outcomes) + logged.join('\n')).not.toContain(SECRET);
    expect(failing.received.map((x) => JSON.stringify(x.headers) + x.body).join('')).not.toContain(SECRET);
  });

  it('bootstrap refuses a configured plugin it is not given, and a given plugin the config does not list', () => {
    const engine = createWorkEngine();
    const config = parseIntegrationConfig({ version: 1, integrations: [{ id: 'hopper', kind: 'plugin', subscriptions: [] }] }, resolveSecret);
    expect(() => bootstrapIntegrations(engine, config, { resolveSecret })).toThrow(/"hopper" is configured, but no such plugin was given/);
    const stray = { plugin: { manifest: manifest({ id: 'stray' }) }, handler: () => {} };
    expect(() => bootstrapIntegrations(engine, config, { resolveSecret, plugins: { hopper: { plugin: { manifest: manifest({ id: 'hopper' }) }, handler: () => {} }, stray } })).toThrow(
      /"stray" was given, but the integration config does not list it/,
    );
    expect(engine.registry.list()).toEqual([]);
  });

  it('registers every integration with the subscriptions of the config, and stop unregisters them', async () => {
    const r = await receiver();
    const seen: string[] = [];
    const plugin: WorkEnginePlugin = { manifest: manifest({ id: 'hopper', subscriptions: [{ event_type: 'job.*' }] }) };
    const { engine, running } = setUp(
      [
        { id: 'hopper', kind: 'plugin', subscriptions: [{ event_type: 'work_item.created' }] },
        { id: 'tower', kind: 'consumer', subscriptions: [{ event_type: '*' }] },
        hook('tower-hook', r.url),
      ],
      { hopper: { plugin, handler: (e) => void seen.push(e.event_type) } },
    );
    expect(engine.registry.list().map((m) => [m.id, m.subscriptions.map((s) => s.event_type)])).toEqual([
      ['hopper', ['work_item.created']],
      ['tower', ['*']],
      ['tower-hook', ['work_item.*']],
    ]);
    running.stop();
    expect(engine.registry.list()).toEqual([]);
    await engine.submitWork(submit());
    await running.idle();
    expect(seen).toEqual([]);
    expect(r.received).toEqual([]);
  });
});
