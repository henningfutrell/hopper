// Running grok-bot-jev's router once per job through gate_shim.py (design.md "Gate router"). Any
// failure is advice with `source: fallback` — the router's own documented safe fallback — never a throw. Each run of the
// shim is one recorded call (issue #3319, `PluginContext.recordCall`): the options, the facts and the gates, and the pick.
import { maskSecret } from '../../../secrets/mask.ts';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeArgv, scrubbedEnv } from '../../claude-print.ts';
import type { Advice, AdviceAction, Clock, Job, PluginContext, Router } from '../../sdk.ts';
import { userProcessEnv } from '../../../executors/env.ts';
import { factVerdict, META_KEYS } from './facts.ts';

const SHIM = fileURLToPath(new URL('./gate_shim.py', import.meta.url));
const ACTIONS: readonly string[] = [
  'proceed_full', 'reuse_cache', 'stop_retry', 'run_deterministic',
  'chat_only', 'ask_human', 'allow_subagent', 'research_capped',
] satisfies AdviceAction[];
/**
 * The gates Jev answers, through TypeSafe, once its key is set: crisp classifications of the job state,
 * where TypeSafe's calibrated probabilities feed Jev's thresholds (owner decision, 2026-10-03, issue #19).
 * The Claude model answers the rest. Fixed: which gate goes where is the router's, not a setting (issue #217).
 */
export const JEV_GATES: readonly string[] = ['intent', 'reuse_cache', 'stop_retry'];
/**
 * The Claude model's answers to the gates, keyed by gate name and grouped by gate type (Jev's own
 * grouping). Draft-07 literal, as claude-print.ts requires; the shim checks names and labels.
 */
const GATE_ANSWERS_SCHEMA = {
  type: 'object',
  properties: {
    choices: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        properties: { choice: { type: 'string' }, probabilities: { type: 'object', additionalProperties: { type: 'number', minimum: 0, maximum: 1 } } },
        required: ['choice', 'probabilities'],
      },
    },
    nouls: { type: 'object', additionalProperties: { type: 'number', minimum: 0, maximum: 1 } },
    scores: { type: 'object', additionalProperties: { type: 'number', minimum: 0 } },
  },
  required: ['choices', 'nouls', 'scores'],
};

export interface GateRouterShimOptions {
  /** The grok-bot-jev checkout (absolute). */
  jevPath: string;
  python: string;
  /** The Claude model, for the `claude` on PATH. */
  model: string;
  /** The user's TypeSafe API key (issue #657: kept in the vault's system scope), asked on every call; undefined: Jev off. */
  typesafeKey(): string | undefined;
  dataDir: string;
  clock: Clock;
  timeoutMs: number;
  /** Over the daemon's environment: the user's CLI config dirs, for the claude the shim starts (issue #158). */
  userEnv?: Readonly<Record<string, string>>;
  /** The host's recorded call (issue #3319): each run of the shim is recorded through it. Absent: not recorded. */
  recordCall?: PluginContext['recordCall'];
}

interface Route {
  action: string;
  reason: string;
  jev_used: boolean;
  details?: Record<string, unknown>;
}

function routerState(job: Job): Record<string, unknown> {
  const { goal, kind, meta = {} } = job.spec;
  const state: Record<string, unknown> = { goal, kind };
  for (const key of META_KEYS) if (key in meta) state[key] = meta[key];
  return state;
}

/**
 * Spawn the shim, feed it the request, resolve with its stdout. Rejects on any failure. The shim
 * runs in its own process group, so a timeout also kills the claude it started.
 */
function runShim(o: GateRouterShimOptions, key: string | undefined, request: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...scrubbedEnv(userProcessEnv(o.userEnv)), PYTHONDONTWRITEBYTECODE: '1' };
    if (key) env.TYPESAFE_API_KEY = key;
    const child = spawn(o.python, [SHIM], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    let stdout = '';
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
      // Named so, its record's outcome is `timeout`.
      settle(() => reject(Object.assign(new Error(`timed out after ${o.timeoutMs} ms`), { name: 'TimeoutError' })));
    }, o.timeoutMs);
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stdin.on('error', () => {}); // a dead child surfaces via 'error' / 'close'
    child.on('error', (e) => settle(() => reject(e)));
    child.on('close', (code) =>
      settle(() => (code === 0 ? resolve(stdout) : reject(new Error(`exit code ${code}`)))),
    );
    child.stdin.end(JSON.stringify(request));
  });
}

function parseRoute(stdout: string): Route {
  const out = JSON.parse(stdout.trim().split('\n').pop() ?? '') as {
    ok: boolean; error?: string; route?: Route;
  };
  if (!out.ok || !out.route) throw new Error(out.error ?? 'no route');
  if (!ACTIONS.includes(out.route.action)) throw new Error(`unknown action ${out.route.action}`);
  return out.route;
}

/** `name` is the plugin id; the host reports the instance name. */
export function createGateRouter(o: GateRouterShimOptions): Router {
  const at = () => o.clock.now().toISOString();
  return {
    name: 'gate-router',
    async advise(job: Job): Promise<Advice> {
      const fixed = factVerdict(job);
      if (fixed) {
        return {
          action: fixed.action, reason: fixed.reason,
          details: { gatesAsked: false, decidedBy: 'facts', rule: fixed.rule }, source: 'gate-router', at: at(),
        };
      }
      try {
        const state = routerState(job);
        // The Claude model: the agent routes' (issue #3329: `plugin:gate-router`, else `plugin:*`, tier cheap), else the plugin's own.
        const ask = async (agent?: { model?: string; effort?: string }): Promise<Route> => parseRoute(await runShim(o, o.typesafeKey() || undefined, {
          jevPath: o.jevPath,
          // The hopper always applies the advice (issue #211): Jev is told it is active.
          mode: 'active',
          logPath: join(o.dataDir, 'gate-router-runs.jsonl'),
          state,
          jevGates: JEV_GATES,
          claude: { argv: ['claude', ...claudeArgv({ model: agent?.model ?? o.model, ...(agent?.effort ? { effort: agent.effort } : {}), jsonSchema: GATE_ANSWERS_SCHEMA })], cwd: o.dataDir },
        }));
        // The record: the options, the facts and which gates Jev answers; the answer the pick, its reason and who answered each gate.
        const route = o.recordCall
          ? await o.recordCall({
            prompt: JSON.stringify({ options: ACTIONS, facts: state, jevGates: JEV_GATES }), harness: 'claude-code', provider: 'anthropic', model: o.model, tier: 'cheap',
            timeoutMs: o.timeoutMs, jobId: job.id, ...(job.source?.repo ? { repo: job.source.repo } : {}),
          }, async (_s, agent) => {
            const r = await ask(agent);
            return { value: r, text: JSON.stringify({ pick: r.action, reason: r.reason, gatesAsked: r.jev_used, ...(r.details?.gatesBy ? { gatesBy: r.details.gatesBy } : {}) }) };
          })
          : await ask();
        return {
          action: route.action as AdviceAction,
          reason: route.reason,
          // `gatesAsked` mirrors grok-bot-jev's own `jev_used`: were the gates asked at all (false: kill
          // switch / bypass). It says nothing of who answered them; `gatesBy` does.
          details: { ...(route.details ?? {}), gatesAsked: route.jev_used },
          source: 'gate-router',
          at: at(),
        };
      } catch (e) {
        // The key is the user's (issue #657): an error that repeats it is masked.
        const why = maskSecret(e instanceof Error ? e.message : String(e), o.typesafeKey(), 'TypeSafe API key');
        return { action: 'proceed_full', reason: `gate router unavailable: ${why}`, details: { gatesAsked: false }, source: 'fallback', at: at() };
      }
    },
  };
}
