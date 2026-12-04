// The built-in memory backend `http` (issue #3174 part 7, design.md "A memory backend kept outside the hopper"): the memory
// entries kept in a remote store over HTTP, with the memory backend key. It answers from its own copy, loaded in create and
// read again at each sync; a change is sent to the remote store in order, and sent again until it takes it. Against a fake
// store on loopback (fake-memory-store.ts); never a real URL.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MemoryEntry } from '../../src/domain/repo-memory.ts';
import { systemBackendRefusal, systemSecretKind } from '../../src/domain/vault.ts';
import { parseOptions } from '../../src/plugins/options.ts';
import httpMemory, { type RemoteMemoryBackend } from '../../src/plugins/memory-backend/http/index.ts';
import { startFakeMemoryStore, type FakeMemoryStore } from './fake-memory-store.ts';
import { fakeKit } from './support.ts';

const entry = (id: string, over: Partial<MemoryEntry> = {}): MemoryEntry => ({
  id, repo: 'acme/app', kind: 'convention', text: `Text of ${id}.`, state: 'approved', confidence: 1,
  createdAt: '2026-12-03T10:00:00.000Z', updatedAt: '2026-12-03T10:00:00.000Z', by: 'a person', trust: 'person', ...over,
});

describe('the http memory backend (issue #3174 part 7)', () => {
  let store: FakeMemoryStore;
  let key: string | undefined;
  let warned: string[];
  const made: RemoteMemoryBackend[] = [];

  beforeEach(async () => {
    store = await startFakeMemoryStore();
    key = store.key;
    warned = [];
  });
  afterEach(async () => {
    for (const b of made.splice(0)) b.close?.();
    await store.close();
  });

  async function create(raw: Record<string, unknown> = {}): Promise<RemoteMemoryBackend> {
    const p = parseOptions(httpMemory, { url: store.url, ...raw });
    if (!p.ok) throw new Error(p.error);
    const b = await httpMemory.create({
      clock: { now: () => new Date('2026-12-03T12:00:00.000Z') }, logger: { info() {}, warn: (m: string) => { warned.push(m); } },
      instanceName: 'remote', memoryKey: () => key,
    } as never, p.options as never) as RemoteMemoryBackend;
    made.push(b);
    return b;
  }

  it('takes the store URL, which is command-bearing, and is available with it', async () => {
    expect(parseOptions(httpMemory, {}).ok).toBe(false);
    const p = parseOptions(httpMemory, { url: store.url });
    expect(p).toMatchObject({ ok: true, options: { url: store.url, intervalSeconds: 60 } });
    expect(await httpMemory.detect(fakeKit(), { url: store.url, intervalSeconds: 60 } as never)).toMatchObject({ status: 'available' });
    expect(systemSecretKind('memory-backend-key')).toBe('memory-backend');
    expect(systemBackendRefusal('memory-backend-key')).toBeDefined();
  });

  it('loads the remote entries in create and answers from its copy, newest change first, by store', async () => {
    store.entries.set('a', entry('a', { updatedAt: '2026-12-03T09:00:00.000Z' }));
    store.entries.set('b', entry('b'));
    store.entries.set('c', entry('c', { repo: undefined, store: 'org:acme' }));
    const b = await create();
    expect(b.list('acme/app').map((e) => e.id)).toEqual(['b', 'a']);
    expect(b.list('org:acme').map((e) => e.id)).toEqual(['c']);
    expect(b.list().map((e) => e.id).sort()).toEqual(['a', 'b', 'c']);
    expect(b.get('a')).toEqual(entry('a', { updatedAt: '2026-12-03T09:00:00.000Z' }));
    expect(store.seen[0]).toEqual({ method: 'GET', path: '/memory/entries', authorization: `Bearer ${store.key}` });
  });

  it('sends a put and a remove to the remote store with the key, in order', async () => {
    store.entries.set('old', entry('old'));
    const b = await create();
    b.put(entry('new'));
    expect(b.get('new')).toMatchObject({ id: 'new' });
    expect(b.remove('old')).toBe(true);
    expect(b.remove('none')).toBe(false);
    await b.sync();
    expect([...store.entries.keys()]).toEqual(['new']);
    expect(store.seen.slice(1).map((s) => `${s.method} ${s.path}`)).toEqual(['PUT /memory/entries/new', 'DELETE /memory/entries/old', 'GET /memory/entries']);
  });

  it('a change the remote store did not take is kept and sent again, and the store\'s copy does not overwrite it', async () => {
    store.entries.set('a', entry('a'));
    const b = await create();
    store.down = true;
    b.put(entry('a', { text: 'Changed here.' }));
    await b.sync();
    expect(b.get('a')?.text).toBe('Changed here.');
    expect(warned.join('\n')).toContain('503');
    store.down = false;
    await b.sync();
    expect(store.entries.get('a')?.text).toBe('Changed here.');
    expect(b.get('a')?.text).toBe('Changed here.');
  });

  it('a sync reads the store\'s changes: a new entry, a changed one, and one removed there', async () => {
    store.entries.set('a', entry('a'));
    store.entries.set('b', entry('b'));
    const b = await create();
    store.entries.set('a', entry('a', { state: 'retracted' }));
    store.entries.delete('b');
    store.entries.set('c', entry('c'));
    await b.sync();
    expect(b.list().map((e) => [e.id, e.state]).sort()).toEqual([['a', 'retracted'], ['c', 'approved']]);
  });

  it('with no key, or a store it cannot read, every call throws until a sync reads it: the database answers meanwhile', async () => {
    key = undefined;
    store.entries.set('a', entry('a'));
    const b = await create();
    expect(() => b.list()).toThrow(/memory backend key/);
    expect(() => b.put(entry('x'))).toThrow(/memory backend key/);
    expect(store.seen).toEqual([]);
    key = 'not-the-key';
    await b.sync();
    expect(() => b.get('a')).toThrow(/401/);
    expect(JSON.stringify(warned)).not.toContain('not-the-key');
    key = store.key;
    await b.sync();
    expect(b.list().map((e) => e.id)).toEqual(['a']);
  });

  it('an answer that is not a list of entries is not read', async () => {
    store.entries.set('a', { id: 'a' } as MemoryEntry);
    const b = await create();
    expect(() => b.list()).toThrow(/not a memory entry/);
  });
});
