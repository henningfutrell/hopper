// A plugin's one host function for a model call (issue #3317, docs/plugins.md "Agent and model calls"): the locked-down
// `claude -p` runner the claude plugins share (claude-print.ts), in the plugin's scratch dir, recorded through the recorded
// agent-call API — class `supporting`, caller `plugin:<id>`, the hopper as actor — when the host was given one.
import { z } from 'zod';
import type { AgentCalls, AgentCallUse } from '../domain/agent-calls.ts';
import { printTurnTokenUse } from '../domain/token-usage.ts';
import { CLAUDE_TIMEOUT_MS, claudePrint, type ClaudePrintOptions } from './claude-print.ts';
import type { PluginAgentCallAnswer, PluginAgentCallAsk } from './sdk.ts';

const OUTPUT = z.record(z.string(), z.unknown());

export interface PluginAgentCallOptions {
  plugin: string;
  cwd: string;
  userEnv: Readonly<Record<string, string>>;
  /** The recorder; absent: the call runs, and nothing is recorded. */
  calls?: AgentCalls | undefined;
  /** Default: `claudePrint`, the `claude` on PATH. */
  print?: typeof claudePrint;
  bin?: string;
}

/** The call's use from the CLI's JSON result: every model's counts summed, and its cost when it said one. */
function useOf(result: unknown): AgentCallUse | undefined {
  const at = new Date().toISOString();
  const use = printTurnTokenUse(result, { first: at, last: at });
  const cost = (result as { total_cost_usd?: unknown } | null)?.total_cost_usd;
  if (!use && typeof cost !== 'number') return undefined;
  const sum = (k: 'input' | 'output' | 'cacheRead' | 'cacheWrite'): number => (use?.models ?? []).reduce((n, m) => n + m[k], 0);
  return { input: sum('input'), output: sum('output'), cacheRead: sum('cacheRead'), cacheWrite: sum('cacheWrite'), ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}) };
}

/** How a failed print run ended, by the reason `claudePrint` gives. */
const endOf = (error: string): 'timeout' | 'cancelled' | 'error' => (error.startsWith('timeout') ? 'timeout' : error === 'aborted' ? 'cancelled' : 'error');

export function pluginAgentCall(o: PluginAgentCallOptions): (ask: PluginAgentCallAsk) => Promise<PluginAgentCallAnswer> {
  const print = o.print ?? claudePrint;
  return async (ask) => {
    const timeoutMs = ask.timeoutMs ?? CLAUDE_TIMEOUT_MS;
    let result: unknown;
    const options: ClaudePrintOptions = {
      bin: o.bin ?? 'claude', model: ask.model, ...(ask.effort ? { effort: ask.effort } : {}), cwd: o.cwd, timeoutMs, jsonSchema: ask.jsonSchema, userEnv: o.userEnv,
      onResult: (r) => { result = r; },
    };
    const run = async (signal: AbortSignal) => {
      const said = await print(options, OUTPUT, ask.prompt, signal) as Record<string, unknown>;
      // A failed run answers `{ error }` alone: so does an output whose only field is a string `error`, read as a failure.
      const failed = Object.keys(said).length === 1 && typeof said.error === 'string' ? said.error : undefined;
      if (failed !== undefined) return { value: { error: failed } as PluginAgentCallAnswer, outcome: endOf(failed), error: failed };
      const { model: ran, ...output } = said;
      const model = typeof ran === 'string' ? ran : undefined;
      const use = useOf(result);
      const value: PluginAgentCallAnswer = { output, ...(model ? { model } : {}), ...(use?.costUsd !== undefined ? { costUsd: use.costUsd } : {}) };
      return { value, text: JSON.stringify(output), ...(model ? { callee: { model } } : {}), ...(use ? { use } : {}) };
    };
    const signal = ask.signal ?? new AbortController().signal;
    if (!o.calls) return (await run(signal)).value;
    const scope = { ...(ask.jobId ? { jobId: ask.jobId } : {}), ...(ask.repo ? { repo: ask.repo } : {}), ...(ask.issue ? { issue: ask.issue } : {}), ...(ask.project ? { project: ask.project } : {}) };
    try {
      return await o.calls.record({
        class: 'supporting', caller: { subsystem: `plugin:${o.plugin}`, actor: { kind: 'hopper' } },
        callee: { harness: 'claude-code', provider: 'anthropic', requestedModel: ask.model, ...(ask.effort ? { effort: ask.effort } : {}) }, scope, prompt: ask.prompt, timeoutMs,
      }, run, signal);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  };
}
