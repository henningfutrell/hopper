// The memory backend key (issue #3174 part 7, design.md "A memory backend kept outside the hopper"): the key a memory
// backend kept outside the hopper sends to its remote store. Its view, and an admin's set — checked once against the store
// the plugins config names, then kept in the vault's system scope — or remove. The key reads and writes every memory entry
// in the store, so least role admin, then Access decides. Answered as its view, never the key, not cached.
// `hopper memory backend-key` reads and posts here.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { MemoryBackendKeyView } from '../../domain/repo-memory.ts';
import { VAULT_VALUE_MAX } from '../../domain/types.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

export const memoryBackendKeyBody = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('set'), value: z.string().max(VAULT_VALUE_MAX) }),
  z.strictObject({ action: z.literal('remove') }),
]);
const KEY_STATUS = { invalid: 400, forbidden: 403, not_found: 404, conflict: 409, unavailable: 503 } as const;

export const MEMORY_BACKEND_KEY_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/memory-backend-key', tag: 'Jobs', summary: 'The memory backend key', description: 'Issue #3174 part 7: the key the `http` memory backend sends to its remote store — `set`, its `last4` characters, `setAt` and `setBy`, never the key; `problem` when none can be kept or opened. `hopper memory backend-key` reads it. Not cached.', returns: '`MemoryBackendKeyView`' },
  { method: 'post', path: '/ui/api/memory-backend-key', tag: 'Jobs', summary: 'Set or remove the memory backend key', description: 'Issue #3174 part 7. `set` checks `value` once against the remote store, when the plugins config names the `http` memory backend (`GET <url>/entries` with the key), then keeps it in the vault\'s system scope, sealed under `HOPPER_MASTER_KEY`, in place of any key kept (`vault.secret_set`, name `system/memory-backend-key`); a key the store refuses, or a check that cannot reach it, is not kept, and the 400 says why with the key masked. `remove` deletes it (`vault.secret_removed`); 404 when none is set. The backend sends the key at its next call, without a restart. The key reads and writes every memory entry in the store: an admin\'s, then Access (OpenFGA, `system_secret#can_change`) decides; 403 when it does not. 503 when Access cannot be asked, or the runtime gives no `HOPPER_MASTER_KEY`. The answer is the key\'s view (`MemoryBackendKeyView`), never the key. Not cached. `hopper memory backend-key set|remove` posts here.', role: 'admin', body: memoryBackendKeyBody, returns: '`MemoryBackendKeyView`', errors: [400, 403, 404, 503] },
];

export function registerMemoryBackendKeyRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
  app.get('/api/memory-backend-key', async (req, reply): Promise<MemoryBackendKeyView> => {
    reply.header('cache-control', 'no-store');
    return o.tenant(req).memoryBackendKey.view();
  });
  app.post('/ui/api/memory-backend-key', o.admin, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the memory backend key');
    const { memoryBackendKey } = o.tenant(req);
    const edit = parseWith(memoryBackendKeyBody, req.body);
    const who = { userId: s.userId, admin: s.role === 'admin', by: personOf(s) };
    const r = edit.action === 'set' ? await memoryBackendKey.set(edit.value, who) : await memoryBackendKey.remove(who);
    if (!r.ok) throw new HttpError(KEY_STATUS[r.code], r.error);
    return r.view;
  });
}
