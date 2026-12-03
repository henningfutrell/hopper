// A fixture usage collector (issue #3076 part 6): a custom usage source plugin, loaded from the plugin dir, whose instance
// can `collect`. It reads no provider: its calls are the JSON array in `<dir>/calls.json`, each with an ISO `at`; a collect
// answers those after its watermark (a time), or after `lookbackFrom` at the first, and the newest time as its watermark. It
// writes each watermark it was given to `<dir>/asked.json`, and throws while `<dir>/fail` exists. Plain JavaScript: a
// plugin needs nothing of the hopper at runtime.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export default {
  id: 'fixture-collector',
  role: 'usage-source',
  describe: 'a fixture usage collector: model calls from a JSON file',
  options: (z) => z.object({ dir: z.string().min(1) }),
  async detect() { return { status: 'available' }; },
  create(ctx, options) {
    const asked = [];
    return {
      name: ctx.instanceName,
      async poll() { return []; },
      async collect({ since, lookbackFrom }) {
        asked.push(since ?? null);
        writeFileSync(join(options.dir, 'asked.json'), JSON.stringify(asked));
        if (existsSync(join(options.dir, 'fail'))) throw new Error('the export is not there');
        const file = join(options.dir, 'calls.json');
        const calls = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
        const after = since ?? lookbackFrom;
        const fresh = calls.filter((c) => c.at > after);
        return { calls: fresh, watermark: fresh.reduce((m, c) => (c.at > m ? c.at : m), after) };
      },
    };
  },
};
