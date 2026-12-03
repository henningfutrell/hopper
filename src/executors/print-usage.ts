// The token use a print-mode turn of codex, opencode, omp and cursor-agent prints (issue #3019 parts 2 and 6, design.md
// "Usage events"): each model call, as the CLI's own JSON events give it, read into usage calls and summed into the turn's
// token use. The shapes are the real CLIs' (codex-cli 0.160 `turn.completed`, opencode 2.1 `step_finish`, omp 18.12
// `agent_end`, cursor-agent 2026.10 and later the result's `usage`, 2026.11.05 and later stream-json's `model_call` lines). Counts and ids only: no text of an event is read.
// Issue #3023 part 34: each call's tool hash from its tool uses' names and inputs (`toolHashOf`), and the turn's prompt hash
// on its first call (`withPromptHash`); only the hashes are kept, never an input or the text.
import { promptHashOf, toolHashOf, type ModelTokenUse, type SessionTokenUse } from '../domain/token-usage.ts';
import { modelNamed, type UsageCall } from '../domain/usage-events.ts';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? v as Json : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
/** A time in milliseconds since the epoch, after 2001, as an ISO time; undefined when it is no such time. */
const msTime = (v: unknown): string | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 1e12 && v < 1e14 ? new Date(v).toISOString() : undefined);

/** When the turn ran, and the model the job asked for (`model`, undefined: the CLI's default). */
export interface TurnAt { first: string; last: string; model?: string | undefined }

/** One tool use as `toolHashOf` takes it, as the session log gives it: its name, then its input as JSON. */
const toolUse = (name: unknown, input: unknown): string => `${String(name)}\n${JSON.stringify(input ?? null)}`;
/** The tool hash of `uses`, as a call's field: none when it used no tool. */
const hashed = (uses: Iterable<string>): { toolHash?: string } => { const h = toolHashOf(uses); return h ? { toolHash: h } : {}; };

/** The input fields of each codex tool item (codex-cli 0.160): not its output, its exit code or its status. */
const CODEX_INPUTS = ['command', 'server', 'tool', 'arguments', 'changes', 'query'] as const;

/**
 * The turn's use with its prompt hash (`promptHashOf` of the text the hopper sent) on its first call only, as the session
 * log gives it to the first call after a prompt. A text that is only white space has none.
 */
export function withPromptHash(use: SessionTokenUse, text: string): SessionTokenUse {
  const [first, ...rest] = use.calls ?? [];
  if (!first || !text.trim()) return use;
  return { ...use, calls: [{ ...first, promptHash: promptHashOf(text) }, ...rest] };
}

/** Each line of `stdout` that is a JSON object. */
function events(stdout: string): Json[] {
  const out: Json[] = [];
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{')) continue;
    try { out.push(obj(JSON.parse(line))); } catch { /* not an event */ }
  }
  return out;
}

/** The calls summed per model, as the token ledger keeps a session's use; each call a turn of its model. Undefined: no tokens. */
export function useOfCalls(calls: UsageCall[], at: TurnAt): SessionTokenUse | undefined {
  const spent = calls.filter((c) => c.input + c.output + c.cacheRead + c.cacheWrite > 0);
  if (spent.length === 0) return undefined;
  const models = new Map<string, ModelTokenUse>();
  for (const c of spent) {
    const was = models.get(c.model) ?? { model: c.model, turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    models.set(c.model, { ...was, turns: was.turns + 1, input: was.input + c.input, output: was.output + c.output, cacheRead: was.cacheRead + c.cacheRead, cacheWrite: was.cacheWrite + c.cacheWrite });
  }
  return { models: [...models.values()].sort((a, b) => a.model.localeCompare(b.model)), first: at.first, last: at.last, calls: spent };
}

/**
 * `codex exec --json`: one `turn.completed` a turn, its `usage` the turn's sum. `input_tokens` holds the cached input, so
 * the cache read is taken out of it. The events name no model: it is the one the job asked for, else codex's default.
 */
export function codexUsage(stdout: string, at: TurnAt): { session: string; use: SessionTokenUse } | undefined {
  let session: string | undefined;
  const calls: UsageCall[] = [];
  const { model, provider } = modelNamed('codex', at.model);
  let tools: string[] = [];
  for (const e of events(stdout)) {
    const item = obj(e.item);
    if (e.type === 'thread.started') session = str(e.thread_id);
    else if (e.type === 'item.completed' && ['command_execution', 'mcp_tool_call', 'file_change', 'web_search'].includes(String(item.type))) {
      tools.push(toolUse(item.type, Object.fromEntries(CODEX_INPUTS.filter((k) => k in item).map((k) => [k, item[k]]))));
    }
    else if (e.type === 'turn.completed' || e.type === 'turn.failed') {
      const u = obj(e.usage), cached = num(u.cached_input_tokens);
      if (!session) continue;
      calls.push({
        id: `${session}@${at.first}:${calls.length}`, turn: `${session}@${at.first}`, at: at.first, model, ...(provider ? { provider } : {}),
        input: Math.max(0, num(u.input_tokens) - cached), output: num(u.output_tokens), cacheRead: cached, cacheWrite: num(u.cache_write_input_tokens),
        ...(num(u.reasoning_output_tokens) ? { reasoning: num(u.reasoning_output_tokens) } : {}), ...(tools.length ? { toolCalls: tools.length } : {}), ...hashed(tools),
        status: e.type === 'turn.failed' ? 'error' : 'ok',
      });
      tools = [];
    }
  }
  const use = session ? useOfCalls(calls, at) : undefined;
  return session && use ? { session, use } : undefined;
}

/**
 * `opencode run --format json`: one `step_finish` a model call, its `tokens` that call's. The events name no model: it is
 * the one the job asked for (`provider/model`), else opencode's default. Its tool calls: the `tool_use` events of its message.
 */
export function opencodeUsage(stdout: string, at: TurnAt): { session: string; use: SessionTokenUse } | undefined {
  let session: string | undefined;
  const calls: UsageCall[] = [];
  const { model, provider } = modelNamed('opencode', at.model);
  const tools = new Map<string, number>(), uses = new Map<string, Map<string, string>>();
  for (const e of events(stdout)) {
    session ??= str(e.sessionID);
    const part = obj(e.part), message = str(part.messageID) ?? '';
    if (e.type === 'tool_use') {
      tools.set(message, (tools.get(message) ?? 0) + 1);
      // Its tool use by its call id, once: its tool and its input.
      const of = uses.get(message) ?? new Map<string, string>();
      of.set(str(part.id) ?? String(of.size), toolUse(part.tool, obj(part.state).input));
      uses.set(message, of);
    }
    if (e.type !== 'step_finish' || part.type !== 'step-finish') continue;
    const t = obj(part.tokens), cache = obj(t.cache), id = str(part.id), time = msTime(e.timestamp);
    if (!id) continue;
    calls.push({
      id, turn: message || id, at: time ?? at.first, model, ...(provider ? { provider } : {}),
      // opencode counts reasoning apart from the output; an event's reasoning is a part of its output (issue #3021 part 5).
      input: num(t.input), output: num(t.output) + num(t.reasoning), cacheRead: num(cache.read), cacheWrite: num(cache.write),
      ...(num(t.reasoning) ? { reasoning: num(t.reasoning) } : {}), ...(tools.get(message) ? { toolCalls: tools.get(message)! } : {}), ...hashed(uses.get(message)?.values() ?? []),
      status: part.reason === 'error' ? 'error' : 'ok',
    });
    tools.delete(message);
    uses.delete(message);
  }
  const use = session ? useOfCalls(calls, at) : undefined;
  return session && use ? { session, use } : undefined;
}

/**
 * `omp -p --mode json`: `agent_end` carries the turn's messages; each assistant message is one model call, with its own
 * `usage`, `model`, `provider` and `responseId`, and its tool calls in its content.
 */
export function ompUsage(stdout: string, at: TurnAt): { session: string; use: SessionTokenUse } | undefined {
  let session: string | undefined;
  const calls: UsageCall[] = [];
  for (const e of events(stdout)) {
    if (e.type === 'session') session = str(e.id);
    if (e.type !== 'agent_end' || !Array.isArray(e.messages) || !session) continue;
    for (const m of (e.messages as unknown[]).map(obj)) {
      if (m.role !== 'assistant' || !m.usage) continue;
      const u = obj(m.usage), named = str(m.model) ? { model: str(m.model)!, provider: str(m.provider) } : modelNamed('omp', at.model);
      const time = msTime(m.timestamp), used = Array.isArray(m.content) ? (m.content as unknown[]).map(obj).filter((c) => c.type === 'toolCall') : [], tools = used.length;
      calls.push({
        id: str(m.responseId) ?? `${session}@${time ?? at.first}:${calls.length}`, turn: `${session}@${at.first}`, at: time ?? at.first,
        model: named.model, ...(named.provider ? { provider: named.provider } : {}),
        input: num(u.input), output: num(u.output), cacheRead: num(u.cacheRead), cacheWrite: num(u.cacheWrite),
        ...(typeof m.duration === 'number' && m.duration >= 0 ? { durationMs: Math.round(m.duration) } : {}), ...(tools ? { toolCalls: tools } : {}), ...hashed(used.map((c) => toolUse(c.name, c.arguments))),
        status: m.stopReason === 'error' || m.stopReason === 'aborted' ? 'error' : 'ok',
      });
    }
  }
  const use = session ? useOfCalls(calls, at) : undefined;
  return session && use ? { session, use } : undefined;
}

/**
 * `cursor-agent -p --output-format stream-json` (parts 6 and 8): JSON events, one per line, the last its `result`. With
 * CURSOR_EMIT_MODEL_CALL_USAGE=1 (cursor-agent 2026.11.05 and later) it prints one `usage` line of subtype `model_call` for
 * each model call: one call each, its id the model call id, its time the line's, its tool calls the `tool_call` lines that
 * name it, its turn the result's `request_id`. A CLI that prints none gives the result's `usage`, the turn's tokens, as one
 * call. Both have the cache reads and writes already out of `inputTokens`. No line names the model by its slug: the model
 * that served is the init line's display name (part 10, `cursorServed`), else the one the job asked for, else cursor-agent's default.
 */
export function cursorUsage(stdout: string, at: TurnAt): { session: string; use: SessionTokenUse } | undefined {
  const lines = events(stdout);
  const result = lines.findLast((e) => e.type === 'result') ?? {};
  const session = str(result.session_id) ?? lines.map((e) => str(e.session_id)).find(Boolean);
  if (!session) return undefined;
  const display = str(lines.find((e) => e.type === 'system' && e.subtype === 'init')?.model);
  const { model, provider } = cursorServed(display, at.model), request = str(result.request_id), turn = request ?? `${session}@${at.first}`;
  const tokens = (u: Json) => ({
    input: num(u.inputTokens), output: num(u.outputTokens), cacheRead: num(u.cacheReadTokens), cacheWrite: num(u.cacheWriteTokens),
    ...(num(u.reasoningTokens) ? { reasoning: num(u.reasoningTokens) } : {}),
  });
  const tools = new Map<string, number>(), uses = new Map<string, string[]>();
  for (const e of lines) {
    const call = str(e.model_call_id);
    if (e.type !== 'tool_call' || e.subtype !== 'completed' || !call) continue;
    tools.set(call, (tools.get(call) ?? 0) + 1);
    // Its ToolCall as proto JSON: one field, its kind (`readToolCall`), whose `args` are its input; never its result.
    const [kind, body] = Object.entries(obj(e.tool_call))[0] ?? ['', undefined];
    uses.set(call, [...(uses.get(call) ?? []), toolUse(kind, obj(body).args)]);
  }
  const calls: UsageCall[] = lines.filter((e) => e.type === 'usage' && e.subtype === 'model_call' && str(e.model_call_id)).map((e) => {
    const id = str(e.model_call_id)!, used = tools.get(id) ?? 0;
    return { id, turn, at: msTime(e.timestamp_ms) ?? at.first, model, ...(provider ? { provider } : {}), ...tokens(obj(e.usage)), ...(used ? { toolCalls: used } : {}), ...hashed(uses.get(id) ?? []), status: 'ok' };
  });
  if (calls.length === 0 && result.usage) {
    const duration = result.duration_api_ms ?? result.duration_ms;
    calls.push({
      id: turn, turn, at: at.first, model, ...(provider ? { provider } : {}), ...tokens(obj(result.usage)),
      ...(typeof duration === 'number' && duration >= 0 ? { durationMs: Math.round(duration) } : {}),
      status: result.is_error ? 'error' : 'ok',
    });
  }
  const use = useOfCalls(calls, at);
  return use ? { session, use } : undefined;
}

/** A display name as a slug: lower case, each run of other characters than letters, digits and `.` one `-`. */
const slugOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * The model that served a cursor-agent turn (issue #3019 part 10). Its init line names it only by its display name
 * ("Claude 4.5 Sonnet"), never by the slug the job asks for (`sonnet-4.5`). When the display name holds each `-` part of
 * the slug asked for, the model asked for served; else the display name's slug did (`claude-4.5-sonnet`): a harness default,
 * or a model the CLI chose. No display name: the model asked for, else cursor-agent's default.
 */
export function cursorServed(display: string | undefined, requested: string | undefined): { model: string; provider?: string } {
  const named = modelNamed('cursor-agent', requested), slug = display ? slugOf(display) : '';
  if (!slug) return named;
  const parts = new Set(slug.split('-'));
  return requested && named.model.toLowerCase().split('-').every((p) => parts.has(p)) ? named : { model: slug };
}
