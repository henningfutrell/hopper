// The turn signals a print-mode turn's answer shows (issue #3020 part 4, design.md "Routing strategies"): what the `stage`
// strategy reads before the next turn — tool errors, a context compaction, passing tests, image input. Each CLI says what
// it can in its own JSON; what a CLI does not print stays false or 0. Counts only: no text of an event is kept. The shapes
// are the real CLIs' (claude 2.1 `permission_denials`, codex-cli 0.160 `command_execution`, opencode 2.1 `tool_use` and
// `compaction` parts, omp 18.12 `toolResult` messages, cursor-agent 2026.11 stream-json `tool_call` lines, issue #3019 part 9).
import { TEST_RUN } from '../domain/token-usage.ts';
import { NO_SIGNALS, type TurnSignals } from '../domain/routing-stage.ts';
import type { PrintAgent } from './print-agents.ts';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? v as Json : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);

function events(stdout: string): Json[] {
  const out: Json[] = [];
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{')) continue;
    try { out.push(obj(JSON.parse(line))); } catch { /* not an event */ }
  }
  return out;
}

/** Signals from tool runs: each `[failed, a test run]`; tests passed when a test run passed and none failed. */
function fromRuns(runs: [boolean, boolean][], more: Partial<TurnSignals> = {}): TurnSignals {
  const tests = runs.filter(([, t]) => t);
  return { ...NO_SIGNALS, toolErrors: runs.filter(([f]) => f).length, testsPassed: tests.length > 0 && tests.every(([f]) => !f), ...more };
}

const isTest = (command: unknown): boolean => typeof command === 'string' && TEST_RUN.test(command);

/** A cursor-agent tool result's cases that say the call did not do its work (its ToolCall's proto JSON, 2026.11). */
const CURSOR_FAILED = ['error', 'failure', 'rejected', 'timeout', 'spawnError', 'permissionDenied'];

const READERS: Partial<Record<PrintAgent, (stdout: string) => TurnSignals>> = {
  // One JSON result: only the tool calls it refused are said.
  claude(stdout) {
    let r: Json;
    try { r = obj(JSON.parse(stdout.trim())); } catch { return NO_SIGNALS; }
    return { ...NO_SIGNALS, toolErrors: list(r.permission_denials).length };
  },
  codex: (stdout) => fromRuns(events(stdout).map((e) => obj(e.item)).filter((i) => i.type === 'command_execution' && typeof i.exit_code === 'number')
    .map((i) => [i.exit_code !== 0, isTest(i.command)])),
  opencode(stdout) {
    const parts = events(stdout).map((e) => obj(e.part));
    const runs = parts.filter((p) => p.type === 'tool' && ['completed', 'error'].includes(String(obj(p.state).status)))
      .map((p): [boolean, boolean] => [obj(p.state).status === 'error' || (typeof obj(obj(p.state).metadata).exit === 'number' && obj(obj(p.state).metadata).exit !== 0), isTest(obj(obj(p.state).input).command)]);
    return fromRuns(runs, { compacted: parts.some((p) => p.type === 'compaction') });
  },
  // Each completed `tool_call` line holds one tool case (`shellToolCall`, `readToolCall`, ...) with its `args` and `result`.
  // It prints no compaction and takes no image from the hopper.
  'cursor-agent': (stdout) => fromRuns(events(stdout).filter((e) => e.type === 'tool_call' && e.subtype === 'completed')
    .map((e) => obj(Object.values(obj(e.tool_call))[0])).map((t): [boolean, boolean] => {
      const result = obj(t.result), exit = obj(result.success).exitCode;
      return [CURSOR_FAILED.some((k) => k in result) || (typeof exit === 'number' && exit !== 0), isTest(obj(t.args).command)];
    })),
  omp(stdout) {
    const messages = events(stdout).filter((e) => e.type === 'agent_end').flatMap((e) => list(e.messages));
    const calls = new Map(messages.flatMap((m) => list(m.content)).filter((c) => c.type === 'toolCall').map((c) => [c.id, obj(c.arguments).command]));
    const runs = messages.filter((m) => m.role === 'toolResult').map((m): [boolean, boolean] => [m.isError === true, isTest(calls.get(m.toolCallId))]);
    const image = messages.some((m) => m.role !== 'assistant' && list(m.content).some((c) => c.type === 'image'));
    return fromRuns(runs, { image });
  },
};

/** The signals of a turn's output; none for a CLI the hopper reads none from. */
export const turnSignals = (agent: PrintAgent, stdout: string): TurnSignals => READERS[agent]?.(stdout) ?? NO_SIGNALS;
