// The bundled Signal formats (issue #3294 part 6, design.md "The Signal format role"): the nine formats of the signed
// webhooks (issue #3164 parts 3 and 8–11), each a built-in plugin of the `signal-format` role named after its format, so an
// admin turns one off, swaps it for a plugin of their own or adds another beside it in Plugins → Signal formats, with no core
// change. Each needs no setup; each reads with the format's code in `src/domain/signal-formats*.ts`.
import { signalFormat, type SignalFormatId } from '../../domain/signal-formats.ts';
import type { PluginDefinition } from '../sdk.ts';

/** The bundled Signal format `id`, with its line. */
export function signalFormatPlugin(id: SignalFormatId, describe: string): PluginDefinition<'signal-format', Record<string, never>> {
  return {
    id, role: 'signal-format', describe,
    async detect() { return { status: 'available' }; },
    create(ctx) {
      const f = signalFormat(id);
      return {
        name: ctx.instanceName, header: f.header, secretFrom: f.secretFrom,
        signed: (secret, body, signature, at) => f.signed(secret, body, signature, at),
        read: (json, headers, secret) => f.read(json, headers, secret),
        ...(f.acknowledge ? { acknowledge: (kept: { replayed: boolean }) => f.acknowledge!(kept) } : {}),
      };
    },
  };
}
