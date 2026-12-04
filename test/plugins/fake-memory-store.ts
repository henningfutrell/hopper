// A fake remote memory store on loopback (issue #3174 part 7, design.md "A memory backend kept outside the hopper"): the
// protocol the built-in `http` memory backend speaks — `GET <url>/entries`, `PUT <url>/entries/<id>`,
// `DELETE <url>/entries/<id>`, each with `Authorization: Bearer <key>` —, keeping its entries in memory and recording every
// request. Never a real URL: the tests' network guard refuses anything off loopback.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { MemoryEntry } from '../../src/domain/repo-memory.ts';

export interface FakeMemoryStore {
  /** The store's base URL: `<url>/entries` lists. */
  url: string;
  /** The key it takes. */
  key: string;
  entries: Map<string, MemoryEntry>;
  seen: { method: string; path: string; authorization?: string }[];
  /** Answer every request 503. */
  down: boolean;
  close(): Promise<void>;
}

export async function startFakeMemoryStore(key = 'memory-store-key-for-tests-0123'): Promise<FakeMemoryStore> {
  const fake: Omit<FakeMemoryStore, 'url' | 'close'> = { key, entries: new Map(), seen: [], down: false };
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://fake').pathname;
    fake.seen.push({ method: req.method ?? '', path, ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}) });
    const send = (status: number, body?: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(body === undefined ? '' : JSON.stringify(body));
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (fake.down) return send(503, { error: 'down for the test' });
      if (req.headers.authorization !== `Bearer ${fake.key}`) return send(401, { error: 'bad key' });
      if (req.method === 'GET' && path === '/memory/entries') return send(200, { entries: [...fake.entries.values()] });
      const m = /^\/memory\/entries\/([^/]+)$/.exec(path);
      if (!m) return send(404, { error: 'no such path' });
      const id = decodeURIComponent(m[1]!);
      if (req.method === 'PUT') {
        fake.entries.set(id, JSON.parse(Buffer.concat(chunks).toString('utf8')) as MemoryEntry);
        return send(204);
      }
      if (req.method === 'DELETE') return send(fake.entries.delete(id) ? 204 : 404);
      return send(405, { error: 'no such method' });
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return Object.assign(fake, {
    url: `http://127.0.0.1:${port}/memory`,
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }),
  });
}
