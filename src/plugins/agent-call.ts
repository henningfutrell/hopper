// The recorded print run (issues #3317, #3319, design.md "Agent-call records"): the locked-down `claude -p` runner the
// claude plugins share (claude-print.ts), recorded through the recorded agent-call API — class `supporting`, the caller's
// subsystem, the hopper as actor unless it names one — when a recorder is given. `recordedPrint` is what each supporting
// print call of the hopper's own goes through (the fences, triage, the TL;DR, completion model reviews); `pluginAgentCall` is
// a plugin's one host function for a model call (docs/plugins.md "Agent and model calls"), in the plugin's scratch dir.
// With a tier (issue #3329), the agent routes pick the model and effort the run takes, and its fallback when that one fails.
// `pluginRecordCall` records a call a plugin must make itself (issue #3319), such as the gate router's shim.
import { z } from 'zod';
import type { AgentCallActor, AgentCalls, AgentCallScope, AgentCallUse } from '../domain/agent-calls.ts';
import { AGENT_ROUTE_TIERS, TIER_MODELS, type AgentRouteTier } from '../domain/agent-routes.ts';
import { printTurnTokenUse } from '../domain/token-usage.ts';
import { CLAUDE_TIMEOUT_MS, claudePrint, type ClaudePrintOptions } from './claude-print.ts';
import type { PluginAgentCallAnswer, PluginAgentCallAsk, PluginRecordAnswer, PluginRecordAsk, PluginRoutedAgent } from './sdk.ts';

const OUTPUT = z.record(z.string(), z.unknown());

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
/** A failed run answers `{ error }` alone: so does an output whose only field is a string `error`, read as a failure. */
const failureOf = (said: object): string | undefined => {
  const s = said as Record<string, unknown>;
  return Object.keys(s).length === 1 && typeof s.error === 'string' ? s.error : undefined;
};

/**
 * Who records a print run: the recorder, the caller's subsystem, who acted (default: the hopper) and where the call belongs.
 * `tier`: the agent routes pick the run's model and effort for the subsystem and tier (issue #3329); the options' model and
 * effort are the caller's own, used where the route leaves them open.
 */
export interface PrintRecord { calls?: AgentCalls | undefined; subsystem: string; actor?: AgentCallActor; scope?: AgentCallScope; tier?: AgentRouteTier }

/**
 * `claudePrint`, recorded: one supporting call with the prompt, the answer (its JSON, the served model apart), the served
 * model, tokens and cost; a run that fails is recorded with its outcome and answered `{ error }` as before. With no recorder,
 * the run alone. Never throws, as `claudePrint`.
 */
export async function recordedPrint<T extends object>(
  rec: PrintRecord | undefined, options: ClaudePrintOptions, schema: z.ZodType<T>, prompt: string, signal: AbortSignal, print: typeof claudePrint = claudePrint,
): Promise<(T & { model?: string }) | { error: string }> {
  if (!rec?.calls) return print(options, schema, prompt, signal);
  let result: unknown;
  const ran: ClaudePrintOptions = { ...options, onResult: (r) => { result = r; options.onResult?.(r); } };
  try {
    return await rec.calls.record({
      class: 'supporting', caller: { subsystem: rec.subsystem, actor: rec.actor ?? { kind: 'hopper' } },
      callee: { harness: 'claude-code', provider: 'anthropic', requestedModel: options.model, ...(options.effort ? { effort: options.effort } : {}) },
      ...(rec.scope ? { scope: rec.scope } : {}), prompt, timeoutMs: options.timeoutMs,
      ...(rec.tier ? { route: { tier: rec.tier, own: { model: options.model, effort: options.effort } } } : {}),
    }, async (s, agent) => {
      if (agent && agent.harness !== 'claude-code') return { value: { error: `harness ${agent.harness} cannot run this call` }, outcome: 'error', error: `harness ${agent.harness} cannot run this call` };
      const { effort: _own, ...base } = ran;
      const opts: ClaudePrintOptions = agent ? { ...base, model: agent.model ?? base.model, ...(agent.effort ? { effort: agent.effort } : {}) } : ran;
      const said = await print(opts, schema, prompt, s);
      const failed = failureOf(said);
      if (failed !== undefined) return { value: { error: failed }, outcome: endOf(failed), error: failed };
      const { model, ...output } = said as T & { model?: string };
      const use = useOf(result);
      return { value: said, text: JSON.stringify(output), ...(typeof model === 'string' ? { callee: { model } } : {}), ...(use ? { use } : {}) };
    }, signal);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** A plugin's tier: the one it names, else `cheap`. */
const tierOf = (ask: PluginAgentCallAsk): AgentRouteTier => (ask.tier && (AGENT_ROUTE_TIERS as readonly string[]).includes(ask.tier) ? ask.tier : 'cheap');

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

export function pluginAgentCall(o: PluginAgentCallOptions): (ask: PluginAgentCallAsk) => Promise<PluginAgentCallAnswer> {
  return async (ask) => {
    let result: unknown;
    const options: ClaudePrintOptions = {
      bin: o.bin ?? 'claude', model: ask.model ?? TIER_MODELS[tierOf(ask)], ...(ask.effort ? { effort: ask.effort } : {}), cwd: o.cwd, timeoutMs: ask.timeoutMs ?? CLAUDE_TIMEOUT_MS,
      jsonSchema: ask.jsonSchema, userEnv: o.userEnv, onResult: (r) => { result = r; },
    };
    const scope = { ...(ask.jobId ? { jobId: ask.jobId } : {}), ...(ask.repo ? { repo: ask.repo } : {}), ...(ask.issue ? { issue: ask.issue } : {}), ...(ask.project ? { project: ask.project } : {}) };
    const said = await recordedPrint({ calls: o.calls, subsystem: `plugin:${o.plugin}`, scope, tier: tierOf(ask) }, options, OUTPUT, ask.prompt, ask.signal ?? new AbortController().signal, o.print);
    const failed = failureOf(said);
    if (failed !== undefined) return { error: failed };
    const { model: ran, ...output } = said as Record<string, unknown>;
    const model = typeof ran === 'string' ? ran : undefined, costUsd = useOf(result)?.costUsd;
    return { output, ...(model ? { model } : {}), ...(costUsd !== undefined ? { costUsd } : {}) };
  };
}

/**
 * A plugin's `recordCall`: `run` recorded through `calls` as one supporting call, caller `plugin:<plugin>`; no recorder: `run`
 * alone. With a tier, on the `claude` CLI, routed (issue #3329): `run` gets the agent the agent routes pick.
 */
export function pluginRecordCall(o: { plugin: string; calls?: AgentCalls | undefined }): <T>(ask: PluginRecordAsk, run: (signal: AbortSignal, agent?: PluginRoutedAgent) => Promise<PluginRecordAnswer<T>>) => Promise<T> {
  return async <T>(ask: PluginRecordAsk, run: (signal: AbortSignal, agent?: PluginRoutedAgent) => Promise<PluginRecordAnswer<T>>): Promise<T> => {
    const signal = ask.signal ?? new AbortController().signal;
    if (!o.calls) return (await run(signal)).value;
    const tier = ask.tier && (AGENT_ROUTE_TIERS as readonly string[]).includes(ask.tier) && (ask.harness ?? 'claude-code') === 'claude-code' ? ask.tier : undefined;
    const scope = { ...(ask.jobId ? { jobId: ask.jobId } : {}), ...(ask.repo ? { repo: ask.repo } : {}), ...(ask.issue ? { issue: ask.issue } : {}), ...(ask.project ? { project: ask.project } : {}) };
    return o.calls.record<T>({
      class: 'supporting', caller: { subsystem: `plugin:${o.plugin}`, actor: { kind: 'hopper' } }, scope, prompt: ask.prompt,
      callee: { ...(ask.harness ? { harness: ask.harness } : {}), ...(ask.provider ? { provider: ask.provider } : {}), ...(ask.model ? { requestedModel: ask.model } : {}), ...(ask.effort ? { effort: ask.effort } : {}) },
      ...(ask.timeoutMs !== undefined ? { timeoutMs: ask.timeoutMs } : {}), ...(tier ? { route: { tier, own: { model: ask.model, effort: ask.effort } } } : {}),
    }, async (s, agent) => {
      const a = await run(s, agent ? { ...(agent.model ? { model: agent.model } : {}), ...(agent.effort ? { effort: agent.effort } : {}) } : undefined);
      const costUsd = typeof a.costUsd === 'number' && Number.isFinite(a.costUsd) && a.costUsd >= 0 ? a.costUsd : undefined;
      return {
        value: a.value, ...(a.text !== undefined ? { text: a.text } : {}), ...(a.error ? { error: a.error } : {}), ...(a.outcome ? { outcome: a.outcome } : {}),
        ...(a.model ? { callee: { model: a.model } } : {}), ...(costUsd !== undefined ? { use: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd } } : {}),
      };
    }, signal);
  };
}
