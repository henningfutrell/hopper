// database: the memory entries in the user's own database (issue #2847), the memory backend when the plugins config names
// none (issue #3174 part 3). It needs no setup and no credential.
import type { PluginDefinition } from '../../sdk.ts';

const database: PluginDefinition<'memory-backend', Record<string, never>> = {
  id: 'database',
  role: 'memory-backend',
  describe: 'Keeps the memory entries in the hopper\'s own database',
  async detect() { return { status: 'available' }; },
  create(ctx) {
    if (!ctx.memoryDatabase) throw new Error('no database store of the memory entries here');
    return ctx.memoryDatabase;
  },
};

export default database;
