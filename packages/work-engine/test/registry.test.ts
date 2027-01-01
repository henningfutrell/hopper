import { describe, expect, it } from 'vitest';
import { createPluginRegistry } from '../src/index.ts';
import { event, manifest } from './support.ts';

const none = { work_item: null };

describe('plugin registry', () => {
  it('registers a plugin and lists it', () => {
    const registry = createPluginRegistry();
    expect(registry.register(manifest())).toEqual({ ok: true });
    expect(registry.list().map((m) => m.id)).toEqual(['issues-tracker']);
    expect(registry.get('issues-tracker')?.version).toBe('1.0.0');
    expect(registry.get('absent')).toBeUndefined();
  });

  it('refuses a second plugin with the same id and keeps the first', () => {
    const registry = createPluginRegistry();
    registry.register(manifest());
    expect(registry.register(manifest({ version: '2.0.0' }))).toEqual({
      ok: false,
      error: 'duplicate_id',
      message: 'a plugin with id "issues-tracker" is registered already',
    });
    expect(registry.list()).toHaveLength(1);
    expect(registry.get('issues-tracker')?.version).toBe('1.0.0');
  });

  it('refuses a manifest with an empty id or version', () => {
    const registry = createPluginRegistry();
    expect(registry.register(manifest({ id: ' ' }))).toMatchObject({ ok: false, error: 'invalid_manifest' });
    expect(registry.register(manifest({ version: '' }))).toMatchObject({ ok: false, error: 'invalid_manifest' });
    expect(registry.list()).toEqual([]);
  });

  it('unregisters a plugin, its subscriptions with it', () => {
    const registry = createPluginRegistry();
    registry.register(manifest());
    expect(registry.unregister('issues-tracker')).toBe(true);
    expect(registry.unregister('issues-tracker')).toBe(false);
    expect(registry.list()).toEqual([]);
    expect(registry.subscriptionsFor(event(), none)).toEqual([]);
    expect(registry.register(manifest())).toEqual({ ok: true });
  });

  it('keeps a copy of the manifest, so a later change of the caller does not reach it', () => {
    const registry = createPluginRegistry();
    const m = manifest();
    registry.register(m);
    m.capabilities.webhooks = false;
    m.subscriptions.push({ event_type: 'other' });
    expect(registry.capabilitiesOf('issues-tracker')?.webhooks).toBe(true);
    expect(registry.get('issues-tracker')?.subscriptions).toHaveLength(1);
  });

  it('looks up capabilities by plugin and plugins by capability', () => {
    const registry = createPluginRegistry();
    registry.register(manifest());
    registry.register(manifest({ id: 'notes', capabilities: { webhooks: false, polling: false, twoWay: false, freeForm: true } }));
    expect(registry.capabilitiesOf('notes')).toEqual({ webhooks: false, polling: false, twoWay: false, freeForm: true });
    expect(registry.capabilitiesOf('absent')).toBeUndefined();
    expect(registry.withCapability('freeForm').map((m) => m.id)).toEqual(['notes']);
    expect(registry.withCapability('webhooks').map((m) => m.id)).toEqual(['issues-tracker']);
  });

  it('finds the subscriptions an event matches, by event type and filter', () => {
    const registry = createPluginRegistry();
    registry.register(manifest({ id: 'a', subscriptions: [{ event_type: 'work_item.done' }] }));
    registry.register(manifest({ id: 'b', subscriptions: [{ event_type: 'work_item.done', filter: { sources: ['other'] } }] }));
    registry.register(manifest({ id: 'c', subscriptions: [{ event_type: 'work_item.started' }] }));
    registry.register(manifest({ id: 'd', subscriptions: [{ event_type: '*', filter: { sources: ['issues-tracker'] } }] }));
    expect(registry.subscriptionsFor(event(), none).map((s) => s.plugin_id)).toEqual(['a', 'd']);
    expect(registry.subscriptionsFor(event({ source: 'other' }), none).map((s) => s.plugin_id)).toEqual(['a', 'b']);
  });

  it('adds an active subscription with its handler, and takes it away again', async () => {
    const registry = createPluginRegistry();
    registry.register(manifest({ subscriptions: [] }));
    const seen: string[] = [];
    const sub = registry.subscribe('issues-tracker', { event_type: 'work_item.done' }, (e) => {
      seen.push(e.source_event_key);
    });
    expect(sub.ok).toBe(true);
    const [match] = registry.subscriptionsFor(event(), none);
    await match?.handler?.(event(), none);
    expect(seen).toEqual(['evt-1']);
    if (sub.ok) sub.unsubscribe();
    expect(registry.subscriptionsFor(event(), none)).toEqual([]);
  });

  it('refuses a subscription of a plugin it does not know', () => {
    const registry = createPluginRegistry();
    expect(registry.subscribe('absent', { event_type: '*' }, () => {})).toMatchObject({ ok: false, error: 'unknown_plugin' });
  });
});
