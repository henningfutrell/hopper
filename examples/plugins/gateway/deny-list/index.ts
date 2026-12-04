// A gateway: judges untrusted text after the hopper's own prompt filters, while the `promptFilters` security control covers
// the job. It names the lines to take out, each with a short label; the hopper replaces each with a marker that names this
// instance and the label, and tells the job's agent. A gateway never rewrites text. A throw holds the job (fails closed).
// This one takes out each line that holds a phrase of its list, case ignored.
//   gateways: [ { name: deny, plugin: deny-list, options: { phrases: ['deploy key', 'production database'] } } ]
import type { GatewayRequest, GatewayVerdict, PluginDefinition } from 'hopper/plugin';

export default {
  id: 'deny-list',
  role: 'gateway',
  describe: 'Takes out each line of untrusted text that holds a phrase of its list',
  version: '1.0.0', // the plugin's own version, shown in the UI
  contract: 1, // the plugin contract it is written for (design.md "One plugin model")
  options: (z) => z.object({ phrases: z.array(z.string().min(1).max(200)).max(200).default([]) }),
  async detect(_kit, options) {
    return options.phrases.length ? { status: 'available' } : { status: 'needs-setup', reason: 'no phrases', command: 'set phrases in Plugins' };
  },
  create(ctx, options) {
    const phrases = (options.phrases as string[]).map((p: string) => p.toLowerCase());
    return {
      name: ctx.instanceName,
      boundaries: ['intake'],
      async inspect(request: GatewayRequest): Promise<GatewayVerdict> {
        const remove = request.text.split('\n').flatMap((line, i) => (phrases.some((p: string) => line.toLowerCase().includes(p)) ? [{ line: i, label: 'deny-list' }] : []));
        return { remove };
      },
    };
  },
} satisfies PluginDefinition<'gateway'>;
