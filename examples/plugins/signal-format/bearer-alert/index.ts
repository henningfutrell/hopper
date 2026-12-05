// A Signal format: how a signed webhook's deliveries are signed and what their body is. A `signed-webhook` job source whose
// `format` names the instance takes its deliveries through it. This one takes an alert from a tool that can only send a
// bearer token: `authorization: Bearer <the signing secret the hopper made>`, and a body `{ ref, summary, detail?, url? }`.
// An alert whose `state` is `resolved` is skipped. It answers at once and does no I/O.
//   signalFormats: [ { name: hopper, plugin: hopper }, …, { name: bearer, plugin: bearer-alert, options: { label: ops } } ]
//   jobSources: [ { name: ops-alerts, plugin: signed-webhook, options: { format: bearer } } ]
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FormatRead, PluginDefinition } from 'hopper/plugin';

/** Compare in constant time: the hashes have the same length whatever the token is. */
const same = (a: string, b: string): boolean => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

export default {
  id: 'bearer-alert',
  role: 'signal-format',
  describe: 'Alerts from a tool that sends a bearer token and a small JSON body',
  version: '1.0.0', // the plugin's own version, shown in the UI
  contract: 1, // the plugin contract it is written for (design.md "One plugin model")
  options: (z) => z.object({ label: z.string().min(1).max(50).default('alert') }),
  async detect() {
    return { status: 'available' };
  },
  create(ctx, options) {
    return {
      name: ctx.instanceName,
      header: 'authorization',
      secretFrom: 'hopper',
      signed: (secret, _body, header) => header !== undefined && same(header.trim(), `Bearer ${secret}`),
      read(json): FormatRead {
        const a = (json ?? {}) as { ref?: unknown; summary?: unknown; detail?: unknown; url?: unknown; state?: unknown };
        if (typeof a.ref !== 'string' || typeof a.summary !== 'string') return { error: 'ref and summary: missing' };
        if (a.state === 'resolved') return { skip: `alert ${a.ref} is resolved: nothing to work on` };
        const url = typeof a.url === 'string' && /^https?:\/\//.test(a.url) ? a.url : undefined;
        return {
          delivery: {
            id: a.ref.replace(/[^\x21-\x7e]/g, '_').slice(0, 200), title: a.summary.slice(0, 300),
            body: typeof a.detail === 'string' ? a.detail.slice(0, 4000) : '', ...(url ? { url } : {}),
            links: [{ kind: 'incident', ref: `${options.label}:${a.ref}`.slice(0, 300) }], labels: [options.label],
          },
        };
      },
    };
  },
} satisfies PluginDefinition<'signal-format'>;
