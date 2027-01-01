import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createWorkEngine, type OutboundAction, type WorkEngineHost, type WorkEnginePlugin, type WorkItem } from '../src/index.ts';
import { manifest, workItem } from './support.ts';

// A producer and a consumer that know only the engine's contract, never each other.
function producer(host: () => WorkEngineHost, replies: OutboundAction[]): WorkEnginePlugin & { submit(item: WorkItem): ReturnType<WorkEngineHost['submitWork']> } {
  return {
    manifest: manifest({ id: 'notes', capabilities: { webhooks: false, polling: false, twoWay: true, freeForm: true }, subscriptions: [] }),
    executeOutbound: async (action) => {
      replies.push(action);
      return { ok: true };
    },
    submit: (item) => host().submitWork({ kind: 'work_item', source: 'notes', source_kind: 'local', source_event_key: `${item.id}@1`, work_item: item }),
  };
}

function consumer(host: () => WorkEngineHost): WorkEnginePlugin & { start(): void } {
  return {
    manifest: manifest({ id: 'report-writer', capabilities: { webhooks: false, polling: false, twoWay: false, freeForm: false }, subscriptions: [] }),
    start() {
      host().subscribe('report-writer', { event_type: 'work_item.submitted', filter: { repo_or_goal: ['goal:weekly report'] } }, async (_e, ctx) => {
        const item = ctx.work_item;
        if (item === null) return;
        const by = `${item.attribution.owner_user} via ${item.attribution.app}`;
        await host().writeBack({ kind: 'output', work_item_id: item.id, name: 'report', value: `Report for ${by}` });
        await host().writeBack({
          kind: 'outbound',
          action: { plugin_id: item.provenance.plugin_id, work_item_id: item.id, action_type: 'status_reply', idempotency_key: `${item.id}:done`, payload: { by } },
        });
      });
    },
  };
}

describe('a non-git work item, end to end', () => {
  it('flows register → submit → dispatch → write-back with its whole attribution', async () => {
    const engine = createWorkEngine();
    const replies: OutboundAction[] = [];
    const p = producer(() => engine, replies);
    const c = consumer(() => engine);
    expect(engine.register(p)).toEqual({ ok: true });
    expect(engine.register(c)).toEqual({ ok: true });
    c.start();

    const item = workItem({ id: 'wi-9', repo_or_goal: { type: 'goal', goal: 'weekly report' }, attribution: { owner_user: 'user-7', app: 'notes-app' } });
    const r = await p.submit(item);
    expect(r).toEqual({ ok: true, work_item_id: 'wi-9', dispatch: { delivered: 1, duplicate: false, failures: [] } });

    expect(engine.writeBacksOf('wi-9')).toEqual([
      { kind: 'output', work_item_id: 'wi-9', name: 'report', value: 'Report for user-7 via notes-app' },
      { kind: 'outbound', action: expect.objectContaining({ plugin_id: 'notes', payload: { by: 'user-7 via notes-app' } }) },
    ]);
    expect(replies.map((a) => a.payload)).toEqual([{ by: 'user-7 via notes-app' }]);
    expect(engine.workItem('wi-9')?.attribution).toEqual({ owner_user: 'user-7', app: 'notes-app' });
  });

  it('this test imports no git or GitHub module', () => {
    const text = readFileSync(fileURLToPath(import.meta.url), 'utf8');
    const specifiers = [...text.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(specifiers.filter((s) => /git|octokit/i.test(s ?? ''))).toEqual([]);
  });
});
