import { describe, expect, it } from 'vitest';
import { createWorkEngine, type OutboundAction, type WorkEnginePlugin } from '../src/index.ts';
import { manifest, workItem } from './support.ts';

const outbound = (over: Partial<OutboundAction> = {}): OutboundAction => ({
  plugin_id: 'notes',
  work_item_id: 'wi-1',
  action_type: 'status_reply',
  idempotency_key: 'reply-1',
  payload: { text: 'done' },
  ...over,
});

async function engineWithItem(plugins: WorkEnginePlugin[]) {
  const engine = createWorkEngine();
  for (const p of plugins) expect(engine.register(p)).toEqual({ ok: true });
  await engine.submitWork({ kind: 'work_item', source: 'notes', source_kind: 'local', source_event_key: 'n@1', work_item: workItem() });
  return engine;
}

describe('write-back routing', () => {
  it('records an output and an artifact on the work item', async () => {
    const engine = await engineWithItem([{ manifest: manifest({ id: 'notes', subscriptions: [] }) }]);
    expect(await engine.writeBack({ kind: 'output', work_item_id: 'wi-1', name: 'summary', value: 'ok' })).toEqual({ ok: true });
    const artifact = { kind: 'artifact', work_item_id: 'wi-1', name: 'report', media_type: 'text/markdown', uri: 'mem://r' } as const;
    expect(await engine.writeBack(artifact)).toEqual({ ok: true });
    expect(engine.writeBacksOf('wi-1')).toEqual([{ kind: 'output', work_item_id: 'wi-1', name: 'summary', value: 'ok' }, artifact]);
  });

  it('refuses a write-back for a work item it does not hold', async () => {
    const engine = await engineWithItem([]);
    expect(await engine.writeBack({ kind: 'output', work_item_id: 'absent', name: 'x', value: 1 })).toMatchObject({ ok: false });
  });

  it('routes an outbound action to the executeOutbound of the plugin it names, once for each idempotency key', async () => {
    const sent: OutboundAction[] = [];
    const notes: WorkEnginePlugin = {
      manifest: manifest({ id: 'notes', subscriptions: [] }),
      executeOutbound: async (a) => {
        sent.push(a);
        return { ok: true, detail: 'sent' };
      },
    };
    const engine = await engineWithItem([notes]);
    expect(await engine.writeBack({ kind: 'outbound', action: outbound() })).toEqual({ ok: true, outbound: { ok: true, detail: 'sent' } });
    expect(await engine.writeBack({ kind: 'outbound', action: outbound() })).toEqual({ ok: true, outbound: { ok: true, detail: 'sent' } });
    expect(sent).toHaveLength(1);
    expect(engine.writeBacksOf('wi-1')).toEqual([{ kind: 'outbound', action: outbound() }]);
  });

  it('refuses an outbound action for an unknown plugin or one with no executeOutbound', async () => {
    const engine = await engineWithItem([{ manifest: manifest({ id: 'notes', subscriptions: [] }) }]);
    expect(await engine.writeBack({ kind: 'outbound', action: outbound({ plugin_id: 'absent' }) })).toMatchObject({ ok: false });
    expect(await engine.writeBack({ kind: 'outbound', action: outbound() })).toMatchObject({ ok: false });
  });

  it('reports a throwing executeOutbound as a failed write-back, and tries it again at the next call', async () => {
    let calls = 0;
    const notes: WorkEnginePlugin = {
      manifest: manifest({ id: 'notes', subscriptions: [] }),
      executeOutbound: async () => {
        calls += 1;
        if (calls === 1) throw new Error('provider down');
        return { ok: true };
      },
    };
    const engine = await engineWithItem([notes]);
    expect(await engine.writeBack({ kind: 'outbound', action: outbound() })).toEqual({ ok: false, error: 'provider down' });
    expect(await engine.writeBack({ kind: 'outbound', action: outbound() })).toEqual({ ok: true, outbound: { ok: true } });
  });

  it('remembers at most rememberKeys outbound results, and forgets the oldest first (issue #3595)', async () => {
    const sent: string[] = [];
    const notes: WorkEnginePlugin = {
      manifest: manifest({ id: 'notes', subscriptions: [] }),
      executeOutbound: async (a) => { sent.push(a.idempotency_key); return { ok: true }; },
    };
    const engine = createWorkEngine({ rememberKeys: 2 });
    engine.register(notes);
    await engine.submitWork({ kind: 'work_item', source: 'notes', source_kind: 'local', source_event_key: 'n@1', work_item: workItem() });
    for (const key of ['r1', 'r2', 'r3', 'r2', 'r1']) await engine.writeBack({ kind: 'outbound', action: outbound({ idempotency_key: key }) });
    // r1 went when r3 came, so it is sent again; r2 is still remembered.
    expect(sent).toEqual(['r1', 'r2', 'r3', 'r1']);
  });
});
