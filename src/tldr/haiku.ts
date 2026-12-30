// The TL;DR's model (issue #569): Claude Haiku through the `claude` CLI in print mode, locked down as an escalation
// level's run is (`src/plugins/claude-print.ts`): no tools, no MCP, no settings, no session, the answer bound to a
// JSON Schema, the prompt on stdin, in the user's work dir. Jev (issue #550) is not asked: it picks one of a decision's
// options and writes no text. No `claude`, no login, a timeout: an error, never a throw — the card shows the agent's
// own summary then. The user runtime gives `print` (`src/plugins/machine-print.ts`, issue #3544): claude runs on a machine
// signed in to Claude, not in the hopper's container. Each call is recorded through the recorded agent-call API when a recorder is given (issue #3319), caller `tldr`.
import { z } from 'zod';
import type { AgentCalls } from '../domain/agent-calls.ts';
import type { TldrWriter } from '../domain/types.ts';
import { recordedPrint } from '../plugins/agent-call.ts';
import { createTldrs, type Tldrs, type TldrsOptions } from './service.ts';

export type { Tldrs } from './service.ts';

/** The cheap tier's alias: whichever Haiku the `claude` CLI resolves it to. */
export const TLDR_MODEL = 'haiku';
export const TLDR_TIMEOUT_MS = 60_000;

const SCHEMA = { type: 'object', properties: { tldr: { type: 'string' } }, required: ['tldr'], additionalProperties: false };
const reply = z.object({ tldr: z.string() });

export function createHaikuWriter(o: { cwd: string; userEnv?: Readonly<Record<string, string>>; bin?: string; timeoutMs?: number; calls?: AgentCalls | undefined; print?: Parameters<typeof recordedPrint>[5] }): TldrWriter {
  return async (prompt, signal, site) => {
    const r = await recordedPrint({ calls: o.calls, subsystem: site?.subsystem ?? 'tldr', tier: 'cheap', ...(site?.scope ? { scope: site.scope } : {}) }, {
      bin: o.bin ?? 'claude', model: TLDR_MODEL, cwd: o.cwd, timeoutMs: o.timeoutMs ?? TLDR_TIMEOUT_MS, jsonSchema: SCHEMA,
      ...(o.userEnv ? { userEnv: o.userEnv } : {}),
    }, reply, prompt, signal, o.print);
    return 'error' in r ? r : { text: r.tldr, ...(r.model ? { model: r.model } : {}) };
  };
}

/** The TL;DR sweep of one user (`createTldrs`), over their store, with Haiku unless a double is given (tests). */
export function openTldrs(o: Omit<TldrsOptions, 'writer' | 'timeoutMs'> & { cwd: string; userEnv?: Readonly<Record<string, string>>; writer?: TldrWriter; calls?: AgentCalls; print?: Parameters<typeof recordedPrint>[5] }): Tldrs {
  const { cwd, userEnv, writer, calls, print, ...rest } = o;
  return createTldrs({ ...rest, timeoutMs: TLDR_TIMEOUT_MS, writer: writer ?? createHaikuWriter({ cwd, ...(userEnv ? { userEnv } : {}), calls, ...(print ? { print } : {}) }) });
}
