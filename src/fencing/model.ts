// Tool-less fencing's model (issue #3176 part 2): Claude through the `claude` CLI in print mode, locked down as an escalation
// level's run is (`src/plugins/claude-print.ts`): `--tools ""` (no tools, so no shell), `--strict-mcp-config` with no MCP
// config (no MCP), `--setting-sources ""` (no hooks, no project or user settings), no session, the answer bound to a JSON
// Schema, the prompt on stdin, in the user's work dir. It writes nothing: its answer is all it gives, and the hopper keeps
// it on the job. Each call is recorded through the recorded agent-call API when a recorder is given (issue #3319): caller
// `fencing` (a job's prompt), `fencing:proxy-read` (a read through the GitHub proxy) or `triage`. Composed by the user
// runtime alone.
import type { AgentCalls } from '../domain/agent-calls.ts';
import type { FenceWriter } from '../domain/fencing.ts';
import { recordedPrint } from '../plugins/agent-call.ts';
import { FENCE_TIMEOUT_MS } from './service.ts';
import { FENCE_JSON_SCHEMA, fenceReply } from './text.ts';
import type { TriageWriter } from '../domain/triage.ts';
import { TRIAGE_JSON_SCHEMA, triageReply } from './triage-text.ts';

/** The cheap tier's alias: a summary needs no strong model. */
export const FENCE_MODEL = 'haiku';

interface WriterOptions { cwd: string; userEnv?: Readonly<Record<string, string>>; bin?: string; calls?: AgentCalls | undefined; print?: Parameters<typeof recordedPrint>[5] }

/** The record's caller: the site's subsystem, else `fencing` (a job's prompt). */
export function createClaudeFenceWriter(o: WriterOptions): FenceWriter {
  return async (prompt, signal, site) => {
    const r = await recordedPrint({ calls: o.calls, subsystem: site?.subsystem ?? 'fencing', tier: 'cheap', ...(site?.scope ? { scope: site.scope } : {}) }, {
      bin: o.bin ?? 'claude', model: FENCE_MODEL, cwd: o.cwd, timeoutMs: FENCE_TIMEOUT_MS, jsonSchema: FENCE_JSON_SCHEMA,
      ...(o.userEnv ? { userEnv: o.userEnv } : {}),
    }, fenceReply, prompt, signal, o.print);
    return 'error' in r ? r : { summary: r.summary, flags: r.flags, ...(r.model ? { model: r.model } : {}) };
  };
}

/** Read-only triage's step (issue #3176 part 3): the same lockdown and model, its answer a summary, flags, a rank and a reason. */
export function createClaudeTriageWriter(o: WriterOptions): TriageWriter {
  return async (prompt, signal, site) => {
    const r = await recordedPrint({ calls: o.calls, subsystem: site?.subsystem ?? 'triage', tier: 'cheap', ...(site?.scope ? { scope: site.scope } : {}) }, {
      bin: o.bin ?? 'claude', model: FENCE_MODEL, cwd: o.cwd, timeoutMs: FENCE_TIMEOUT_MS, jsonSchema: TRIAGE_JSON_SCHEMA,
      ...(o.userEnv ? { userEnv: o.userEnv } : {}),
    }, triageReply, prompt, signal, o.print);
    return 'error' in r ? r : { summary: r.summary, flags: r.flags, rank: r.rank, reason: r.reason, ...(r.model ? { model: r.model } : {}) };
  };
}
