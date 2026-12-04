// A monitor: reads one target for a job that waits on it, `on: monitor <instance> <target>`. The hopper makes the
// fingerprint of the fields it answers and wakes the job when one changes. This one reads a page under the base URL the
// options give (the admin's choice, never the job's): the target is a path below it. Its fields are the status code and a
// hash of the body, never the body itself.
//   monitors: [ { name: status, plugin: http-status, options: { baseUrl: 'https://status.example.com' } } ]
// then a job waits with: on: monitor status /api/v2/status.json
import { createHash } from 'node:crypto';
import type { MonitorObservation, PluginDefinition } from 'hopper/plugin';

export default {
  id: 'http-status',
  role: 'monitor',
  describe: 'Watches the status code and body of a page under a base URL',
  version: '1.0.0', // the plugin's own version, shown in the UI
  contract: 1, // the plugin contract it is written for (design.md "One plugin model")
  options: (z) => z.object({ baseUrl: z.union([z.literal(''), z.string().url()]).default('') }),
  async detect(_kit, options) {
    return options.baseUrl ? { status: 'available' } : { status: 'needs-setup', reason: 'no base URL', command: 'set baseUrl in Plugins' };
  },
  create(ctx, options) {
    const base = options.baseUrl.replace(/\/+$/, '');
    return {
      name: ctx.instanceName,
      check: (target: string) => (/^\/[\w./-]*$/.test(target) && !target.includes('..') ? undefined : 'a target is a path that starts with /'),
      async watch(target: string): Promise<MonitorObservation> {
        const url = `${base}${target}`;
        const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
        if (res.status === 404 || res.status === 410) return { fields: { status: res.status }, url, ended: `the page answered ${res.status}` };
        const body = createHash('sha256').update(await res.text()).digest('hex').slice(0, 16);
        return { fields: { status: res.status, body }, url };
      },
    };
  },
} satisfies PluginDefinition<'monitor'>;
