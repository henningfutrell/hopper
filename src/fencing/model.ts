// Tool-less fencing's model (issue #3176 part 2): Claude through the `claude` CLI in print mode, locked down as an escalation
// level's run is (`src/plugins/claude-print.ts`): `--tools ""` (no tools, so no shell), `--strict-mcp-config` with no MCP
// config (no MCP), `--setting-sources ""` (no hooks, no project or user settings), no session, the answer bound to a JSON
// Schema, the prompt on stdin, in the user's work dir. It writes nothing: its answer is all it gives, and the hopper keeps
// it on the job. Composed by the user runtime alone.
import type { FenceWriter } from '../domain/fencing.ts';
import { claudePrint } from '../plugins/claude-print.ts';
import { FENCE_TIMEOUT_MS } from './service.ts';
import { FENCE_JSON_SCHEMA, fenceReply } from './text.ts';

/** The cheap tier's alias: a summary needs no strong model. */
export const FENCE_MODEL = 'haiku';

export function createClaudeFenceWriter(o: { cwd: string; userEnv?: Readonly<Record<string, string>>; bin?: string }): FenceWriter {
  return async (prompt, signal) => {
    const r = await claudePrint({
      bin: o.bin ?? 'claude', model: FENCE_MODEL, cwd: o.cwd, timeoutMs: FENCE_TIMEOUT_MS, jsonSchema: FENCE_JSON_SCHEMA,
      ...(o.userEnv ? { userEnv: o.userEnv } : {}),
    }, fenceReply, prompt, signal);
    return 'error' in r ? r : { summary: r.summary, flags: r.flags, ...(r.model ? { model: r.model } : {}) };
  };
}
