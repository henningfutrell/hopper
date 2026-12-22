// The token ledger (issue #2302, design.md "The token ledger"): what a job's agent spent, read from its agent session's
// log — the `usage` block of each assistant message, the same data ccusage reads —, never scraped from its terminal.
// Counts and metadata only: no text of the log is kept. Priced by the price book (issue #3021, src/domain/price-book.ts). Pure.
import { createHash } from 'node:crypto';
import { isBilled, SHIPPED_PRICING, type Pricing } from './price-book.ts';
import { UNATTRIBUTED, type TagKey, type UsageAttribution, type UsageTags } from './usage-attribution.ts';
import { mergedParts, useCostUsd, type PricedPart } from './priced-parts.ts';
import { callerOfRow, classOfRow } from './call-spend.ts';
import { CLAUDE_MCP_PREFIX } from './mcp-called.ts';

/** Token counts. `cacheWrite1h`: the part of `cacheWrite` written to the one-hour cache, which costs more. */
export interface TokenCounts { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h?: number }

/**
 * One model's token use: its counts and the assistant messages that spent them (`turns`). `failedTests`: the local test
 * runs its messages started that failed (part 4, a waste signal); absent when none. `parts`: the part of it priced apart —
 * fast speed, the flex or batch tier, reasoning — as its calls said (issue #3021 part 6, src/domain/priced-parts.ts).
 */
export interface ModelTokenUse extends TokenCounts { model: string; turns: number; failedTests?: number; parts?: PricedPart[] }

/**
 * An agent session's token use: per model, by model name, and the times of its first and last counted message. `calls`:
 * the same use one model call at a time (issue #3019, the usage events), counts and ids only; they sum to `models`.
 * `mcpTools`: the names of the MCP tools a session log says it called (issue #3456 part 5), each once; absent when none.
 */
export interface SessionTokenUse { models: ModelTokenUse[]; first?: string; last?: string; calls?: import('./usage-events.ts').UsageCall[]; mcpTools?: string[] }

/**
 * What token use cost (issue #3021). `equivalentUsd`: at list price, always; `billedUsd`: the part of it on accounts whose
 * billing mode bills tokens (`usage-based`, `api-key`); `costKnown` false when a model in it has no price, and
 * `unpricedTokens` are its tokens, counted as no cost.
 */
export interface TokenCost { equivalentUsd: number; billedUsd: number; costKnown: boolean; unpricedTokens: number }

/** Token use summed, with its cost; `costUsd`, `costKnown`: its list-price equivalent, as `cost` says. */
export interface TokenTotals extends TokenCounts {
  turns: number; costUsd: number; costKnown: boolean; cost: TokenCost; failedTests?: number;
  /**
   * The supporting calls (issue #3321) whose provider reported no tokens and no cost (Jev): their use is unknown, never zero.
   * Absent: none.
   */
  unknownCalls?: number;
}

/** The list-price equivalent in US dollars of `t` on `model`, at the price valid on the day of `at`; undefined: no price. */
export function estimatedCostUsd(model: string, t: TokenCounts, pricing: Pricing = SHIPPED_PRICING, at?: string): number | undefined {
  const p = pricing.priceOf(model, at);
  if (!p) return undefined;
  const hour = Math.min(t.cacheWrite1h ?? 0, t.cacheWrite);
  return (t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead + (t.cacheWrite - hour) * p.cacheWrite5m + hour * p.cacheWrite1h) / 1_000_000;
}

/** A model's output price in US dollars per million tokens in the price book (shipped list prices by default); undefined: no price. */
export const outputPriceUsd = (model: string, pricing: Pricing = SHIPPED_PRICING): number | undefined => pricing.priceOf(model)?.output;

/** A shell command that runs a test suite: its failure is a failed test run. Only the count is kept, never the command. */
export const TEST_RUN = /(^|[\s;&|(])(npx |pnpm |yarn |bunx? )?(vitest|jest|mocha|pytest|playwright test|rspec|go test|cargo test|dotnet test|mvn( -\S+)* test|gradle test|(npm|pnpm|yarn|bun) (run )?test)\b/;

/**
 * A model call's tool hash (issue #3023 part 20, the runaway rule's repeated tool call): the first 16 hex characters of the
 * SHA-256 of its tool uses — each its name and its input as JSON, in sorted order —, so two calls that asked for the same
 * tool uses have the same hash. Only the hash is kept, never a name or an input. Undefined: the call used no tool.
 */
export function toolHashOf(uses: Iterable<string>): string | undefined {
  const sorted = [...uses].sort();
  return sorted.length ? createHash('sha256').update(sorted.join('\0')).digest('hex').slice(0, 16) : undefined;
}

/**
 * A prompt's hash (issue #3023 part 23, the rogue prompt rule's repeated prompt): the first 16 hex characters of the SHA-256
 * of its text, trimmed, so the same prompt sent again has the same hash. Only the hash is kept, never the text.
 */
export const promptHashOf = (text: string): string => createHash('sha256').update(text.trim()).digest('hex').slice(0, 16);

/**
 * The text of a prompt a session log line holds — a user message a person or the hopper sent, as a string or text blocks —,
 * or undefined: a tool result, the agent's own note (`isMeta`), a compaction summary, or no text.
 */
function promptTextOf(o: { type?: unknown; isMeta?: unknown; isCompactSummary?: unknown; message?: { role?: unknown; content?: unknown } }): string | undefined {
  if (o.type !== 'user' || o.isMeta === true || o.isCompactSummary === true || o.message?.role !== 'user') return undefined;
  const content = o.message.content;
  if (typeof content === 'string') return content.trim() ? content : undefined;
  if (!Array.isArray(content) || content.some((b: { type?: unknown }) => b?.type !== 'text')) return undefined;
  const text = (content as { text?: unknown }[]).map((b) => (typeof b.text === 'string' ? b.text : '')).join('\n');
  return text.trim() ? text : undefined;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * The token use in an agent session's log (JSON lines). Each assistant message counts once — a message is written again as
 * it streams, so the last line of each message id and request id wins —, a synthetic one (`<synthetic>`, the agent's own)
 * not at all. Lines that are not JSON are passed over. A shell command that runs tests and whose tool result is an error is a
 * failed test run, counted on the model that ran it. The first call after a prompt (`promptTextOf`) has its prompt hash.
 */
export function sessionTokenUse(log: string): SessionTokenUse {
  const byMessage = new Map<string, { model: string; id: string; at?: string; counts: TokenCounts; tools: Map<string, string>; tier?: string; speed?: string; promptHash?: string }>();
  /** The hash of the prompt no call answered yet. */
  let prompt: string | undefined;
  /** Each test run started, by its tool use id: the model that ran it. */
  const testRuns = new Map<string, string>();
  const failed = new Set<string>(), mcpTools = new Set<string>();
  for (const text of log.split('\n')) {
    if (text.includes('"tool_result"') && text.includes('"is_error":true')) {
      try {
        const content = (JSON.parse(text) as { message?: { content?: unknown } }).message?.content;
        if (Array.isArray(content)) for (const b of content as { type?: unknown; tool_use_id?: unknown; is_error?: unknown }[]) if (b.type === 'tool_result' && b.is_error === true && typeof b.tool_use_id === 'string') failed.add(b.tool_use_id);
      } catch { /* not JSON */ }
      continue;
    }
    if (text.includes('"type":"user"') && !text.includes('"tool_result"')) {
      try {
        const said = promptTextOf(JSON.parse(text) as Parameters<typeof promptTextOf>[0]);
        if (said !== undefined) prompt = promptHashOf(said);
      } catch { /* not JSON */ }
      continue;
    }
    if (!text.includes('"usage"')) continue;
    let o: { type?: unknown; timestamp?: unknown; requestId?: unknown; message?: { id?: unknown; model?: unknown; usage?: Record<string, unknown> } };
    try { o = JSON.parse(text) as typeof o; } catch { continue; }
    const m = o.message, u = m?.usage;
    if (o.type !== 'assistant' || !u || typeof m.model !== 'string' || m.model === '<synthetic>') continue;
    const content = (m as { content?: unknown }).content;
    const key = `${typeof m.id === 'string' ? m.id : byMessage.size}:${typeof o.requestId === 'string' ? o.requestId : ''}`;
    const was = byMessage.get(key);
    // A message's content blocks may come on lines of their own: its tool uses are every line's, each once, by its id: its
    // name and input, for its tool hash.
    const tools = was?.tools ?? new Map<string, string>();
    if (Array.isArray(content)) {
      for (const b of content as { type?: unknown; id?: unknown; name?: unknown; input?: { command?: unknown } }[]) {
        if (b.type === 'tool_use' && typeof b.id === 'string') tools.set(b.id, `${String(b.name)}\n${JSON.stringify(b.input ?? null)}`);
        if (b.type === 'tool_use' && typeof b.name === 'string' && b.name.startsWith(CLAUDE_MCP_PREFIX)) mcpTools.add(b.name);
        if (b.type === 'tool_use' && b.name === 'Bash' && typeof b.id === 'string' && typeof b.input?.command === 'string' && TEST_RUN.test(b.input.command)) testRuns.set(b.id, m.model);
      }
    }
    const hour = (u.cache_creation as Record<string, unknown> | undefined)?.ephemeral_1h_input_tokens;
    const counts: TokenCounts = { input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens), ...(num(hour) ? { cacheWrite1h: num(hour) } : {}) };
    // A message is when it was first written. Its event id: the request's, else the message's.
    const at = was?.at ?? (typeof o.timestamp === 'string' ? o.timestamp : undefined);
    const id = typeof o.requestId === 'string' ? o.requestId : typeof m.id === 'string' ? m.id : `message-${byMessage.size}`;
    const tier = typeof u.service_tier === 'string' ? u.service_tier : was?.tier;
    // Its speed (issue #3021 part 5): fast mode is priced apart.
    const speed = typeof u.speed === 'string' ? u.speed : undefined;
    // A new call answers the prompt no call answered yet; a line of a call already seen keeps its own.
    const promptHash = was ? was.promptHash : prompt;
    if (!was) prompt = undefined;
    byMessage.set(key, { model: m.model, id, ...(at ? { at } : {}), ...(speed ? { speed } : {}), counts, tools, ...(tier ? { tier } : {}), ...(promptHash ? { promptHash } : {}) });
  }
  const models = new Map<string, ModelTokenUse>();
  let first: string | undefined, last: string | undefined;
  for (const { model, at, counts } of byMessage.values()) {
    const was = models.get(model) ?? { model, turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    models.set(model, { ...addCounts(was, counts), model, turns: was.turns + 1 });
    if (at && (!first || at < first)) first = at;
    if (at && (!last || at > last)) last = at;
  }
  for (const [id, model] of testRuns) {
    const was = models.get(model);
    if (was && failed.has(id)) was.failedTests = (was.failedTests ?? 0) + 1;
  }
  const calls = [...byMessage.values()].map(({ model, id, at, speed, counts, tools, tier, promptHash }) => {
    const toolHash = toolHashOf(tools.values());
    return { id, model, ...(at ? { at } : {}), ...(speed ? { speed } : {}), ...counts, ...(tools.size ? { toolCalls: tools.size } : {}), ...(tier ? { serviceTier: tier } : {}), ...(toolHash ? { toolHash } : {}), ...(promptHash ? { promptHash } : {}) };
  });
  return { models: [...models.values()].sort((a, b) => a.model.localeCompare(b.model)), ...(first ? { first } : {}), ...(last ? { last } : {}), calls, ...(mcpTools.size ? { mcpTools: [...mcpTools].sort() } : {}) };
}

function addCounts<T extends TokenCounts>(a: T, b: TokenCounts): T {
  const hour = (a.cacheWrite1h ?? 0) + (b.cacheWrite1h ?? 0);
  return { ...a, input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite, ...(hour ? { cacheWrite1h: hour } : {}) };
}

/**
 * The token use a print-mode Claude turn answers (`claude -p --output-format json`, part 6): its `modelUsage`, per model,
 * every model the turn ran — its subagents' too —, counted once. The result names no turns per model: `num_turns` goes to
 * the model that wrote most. The one-hour cache write is the result's own `usage`, which only a one-model turn can be
 * given. `at`: when the turn started and ended. Undefined when it names no use. Counts only, never its text.
 */
export function printTurnTokenUse(result: unknown, at: { first: string; last: string }): SessionTokenUse | undefined {
  const r = (result && typeof result === 'object' ? result : {}) as { num_turns?: unknown; uuid?: unknown; session_id?: unknown; is_error?: unknown; duration_api_ms?: unknown; usage?: { cache_creation?: Record<string, unknown>; service_tier?: unknown }; modelUsage?: unknown };
  const per = r.modelUsage && typeof r.modelUsage === 'object' ? Object.entries(r.modelUsage as Record<string, Record<string, unknown> | null>) : [];
  const models: ModelTokenUse[] = per.map(([model, u]) => ({ model, turns: 0, input: num(u?.inputTokens), output: num(u?.outputTokens), cacheRead: num(u?.cacheReadInputTokens), cacheWrite: num(u?.cacheCreationInputTokens) }))
    .filter((m) => m.input + m.output + m.cacheRead + m.cacheWrite > 0).sort((a, b) => a.model.localeCompare(b.model));
  if (models.length === 0) return undefined;
  const most = models.reduce((a, b) => (b.output > a.output ? b : a));
  most.turns = Math.max(1, Math.floor(num(r.num_turns)));
  const hour = Math.min(num(r.usage?.cache_creation?.ephemeral_1h_input_tokens), models[0]!.cacheWrite);
  if (models.length === 1 && hour) models[0]!.cacheWrite1h = hour;
  // Its usage events (issue #3019): one a model, as the result sums no single call; its id the result's own, else its start.
  const turn = typeof r.uuid === 'string' ? r.uuid : `${typeof r.session_id === 'string' ? r.session_id : 'turn'}@${at.first}`;
  const ms = num(r.duration_api_ms), tier = typeof r.usage?.service_tier === 'string' ? r.usage.service_tier : undefined;
  const calls = models.map(({ model, turns: _, ...counts }) => ({
    id: `${turn}:${model}`, turn, model, at: at.first, ...counts, status: r.is_error === true ? 'error' as const : 'ok' as const, ...(models.length === 1 && ms ? { durationMs: ms } : {}), ...(tier ? { serviceTier: tier } : {}),
  }));
  return { models, ...at, calls };
}

/** A turn's use added to the ledger's rows of its session (part 6): a print-mode turn answers only its own use. */
export function withTurnUse(before: readonly TokenLedgerEntry[], turn: SessionTokenUse): SessionTokenUse {
  const models = new Map<string, ModelTokenUse>();
  for (const { model, turns, input, output, cacheRead, cacheWrite, cacheWrite1h, failedTests, parts } of [...before, ...turn.models]) {
    const was = models.get(model);
    const counts: ModelTokenUse = { model, turns, input, output, cacheRead, cacheWrite, ...(cacheWrite1h ? { cacheWrite1h } : {}), ...(failedTests ? { failedTests } : {}), ...(parts?.length ? { parts } : {}) };
    if (!was) { models.set(model, counts); continue; }
    const failed = (was.failedTests ?? 0) + (failedTests ?? 0), merged = mergedParts([was, counts]);
    models.set(model, { ...addCounts(was, counts), turns: was.turns + turns, ...(failed ? { failedTests: failed } : {}), ...(merged.length ? { parts: merged } : {}) });
  }
  const times = (pick: (u: { first?: string | undefined; last?: string | undefined }) => string | undefined): string[] => [...before, turn].flatMap((u) => { const t = pick(u); return t ? [t] : []; }).sort();
  const first = times((u) => u.first)[0], last = times((u) => u.last).at(-1);
  return { models: [...models.values()].sort((a, b) => a.model.localeCompare(b.model)), ...(first ? { first } : {}), ...(last ? { last } : {}) };
}

/**
 * Model uses summed, each one priced at its own model's price on the day of its last counted message (a ledger row's; a
 * bare use: the newest price), its price parts as their calls (part 6), and billed by its account's billing mode.
 */
export function sumTokenUse(uses: readonly (ModelTokenUse & { last?: string | undefined; readAt?: string; account?: string | undefined; call?: SupportingCallMark | undefined })[], pricing: Pricing = SHIPPED_PRICING): TokenTotals {
  let total: TokenTotals = { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, costKnown: true, cost: { equivalentUsd: 0, billedUsd: 0, costKnown: true, unpricedTokens: 0 } };
  for (const u of uses) {
    if (u.call?.unknown) { total = { ...total, unknownCalls: (total.unknownCalls ?? 0) + 1 }; continue; }
    const cost = callRowCostUsd(u, pricing);
    const failedTests = (total.failedTests ?? 0) + (u.failedTests ?? 0);
    const c = total.cost, known = c.costKnown && cost !== undefined;
    const next: TokenCost = {
      equivalentUsd: c.equivalentUsd + (cost ?? 0), billedUsd: c.billedUsd + (cost !== undefined && isBilled(pricing.modeOf(u.account)) ? cost : 0),
      costKnown: known, unpricedTokens: c.unpricedTokens + (cost === undefined ? u.input + u.output + u.cacheRead + u.cacheWrite : 0),
    };
    total = { ...addCounts(total, u), turns: total.turns + u.turns, costUsd: next.equivalentUsd, costKnown: known, cost: next, ...(failedTests ? { failedTests } : {}) };
  }
  return total;
}

/**
 * A supporting call's mark on a row (issue #3321): the row is not the ledger's but one supporting agent-call record's use
 * (src/domain/call-spend.ts), summed with the ledger's in the `caller` and `class` groups. `costUsd`: the cost its provider
 * reported, used when the price book cannot price its tokens; `unknown`: its provider reported no use at all.
 */
export interface SupportingCallMark { id: string; caller: string; costUsd?: number; unknown?: true }

/** A row's cost: by the price book; a supporting call's own reported cost when the book cannot price its tokens, or it has none. */
function callRowCostUsd(u: ModelTokenUse & { last?: string | undefined; readAt?: string; call?: SupportingCallMark | undefined }, pricing: Pricing): number | undefined {
  const reported = u.call?.costUsd;
  if (reported !== undefined && u.input + u.output + u.cacheRead + u.cacheWrite === 0) return reported;
  return useCostUsd(u.model, u, pricing, u.last ?? u.readAt) ?? reported;
}

/**
 * One row of the token ledger: one model's use in one agent session of one job, as last read. `machineId`, `laneId`: where
 * it was read last; `account`: who that machine's agent tool was last read signed in as, then (the label only, never a token).
 */
export interface TokenLedgerEntry extends ModelTokenUse {
  jobId: string; session: string; readAt: string; machineId?: string; laneId?: string; account?: string; first?: string; last?: string;
  /** Set only on a supporting call's row (issue #3321), never on a row the ledger keeps. `jobId` is then empty when the call names no job. */
  call?: SupportingCallMark;
}

/** Where and when a session's use was read: its machine and lane, and that machine's account then. */
export interface TokenReadAt { readAt: string; machineId?: string | undefined; laneId?: string | undefined; account?: string | undefined }

export interface TokenLedgerRepository {
  /** A session's use, in place of the one read before: the log only grows, so the last read is the whole session. */
  put(jobId: string, session: string, use: SessionTokenUse, at: TokenReadAt): void;
  /**
   * The rows of one job, of the jobs `jobIds` names (issue #3022 part 14: one call for many jobs, read in parts), or of the
   * sessions whose last counted message is at or after `since`; oldest first.
   */
  list(q?: { jobId?: string; jobIds?: readonly string[]; since?: string }): TokenLedgerEntry[];
}

/**
 * What a rollup groups the ledger by. `day`: the UTC day of a session's last counted message. `harness`: the job's executor;
 * `provider`: the model's, as its price names it; `billing_mode`: the account's (issue #3021). `user`, `project` and `tag`
 * (one tag key's values): the job's attribution (part 2, src/domain/usage-attribution.ts); work it names none of is unattributed.
 * `caller` and `class` (issue #3321, src/domain/call-spend.ts): the part of the hopper that made the call, and `job` or
 * `supporting`; a helper run's job counts as the supporting call of its helper.
 */
export const TOKEN_GROUPS = ['job', 'issue', 'repo', 'machine', 'lane', 'account', 'model', 'day', 'harness', 'provider', 'billing_mode', 'user', 'project', 'tag', 'caller', 'class'] as const;
export type TokenGroup = (typeof TOKEN_GROUPS)[number];

/**
 * One group of a rollup: its key (`(none)` when the ledger does not say), its totals and how many jobs it holds. `parts`:
 * when the rollup is split by a second group, the group's rows summed per that group, the costliest first; they sum to it.
 */
export interface TokenRollupRow extends TokenTotals { key: string; jobs: number; parts?: TokenRollupRow[] }

/** What a rollup needs to know of a job: its repository, its issue (`owner/name#N`), its executor (`harness`) and its attribution. */
export interface JobTokenFacts {
  repo?: string | undefined; issue?: string | undefined; harness?: string | undefined; user?: string | undefined; project?: string | undefined; tags?: UsageTags | undefined;
  /** The caller of a helper run's job (issue #3321, `helperCallerOf`): its spend is that helper's supporting calls. Absent: a job of its own. */
  helper?: string | undefined;
}

const NONE = '(none)';

/** The ledger's rows summed per group, the costliest first, then by key; with `split`, each group split by that one too. `tag`: the tag key of a `tag` group. */
export function tokenRollup(entries: readonly TokenLedgerEntry[], by: TokenGroup, facts: (jobId: string) => JobTokenFacts | undefined, split?: TokenGroup, pricing: Pricing = SHIPPED_PRICING, tag?: TagKey): TokenRollupRow[] {
  const keyOf = (e: TokenLedgerEntry): string | undefined => {
    switch (by) {
      case 'job': return e.jobId || undefined;
      case 'issue': return facts(e.jobId)?.issue;
      case 'repo': return facts(e.jobId)?.repo;
      case 'machine': return e.machineId;
      case 'lane': return e.laneId;
      case 'account': return e.account;
      case 'model': return e.model;
      case 'day': return (e.last ?? e.readAt).slice(0, 10);
      case 'harness': return facts(e.jobId)?.harness;
      case 'provider': return pricing.priceOf(e.model, e.last ?? e.readAt)?.provider;
      case 'billing_mode': return pricing.modeOf(e.account);
      case 'user': return facts(e.jobId)?.user ?? UNATTRIBUTED;
      case 'project': return facts(e.jobId)?.project ?? UNATTRIBUTED;
      case 'tag': return (tag && facts(e.jobId)?.tags?.[tag]) || UNATTRIBUTED;
      case 'caller': return callerOfRow(e, (id) => facts(id)?.helper);
      case 'class': return classOfRow(e, (id) => facts(id)?.helper);
    }
  };
  const groups = new Map<string, { rows: TokenLedgerEntry[]; jobs: Set<string> }>();
  for (const e of entries) {
    const key = keyOf(e) ?? NONE;
    const g = groups.get(key) ?? { rows: [], jobs: new Set<string>() };
    g.rows.push(e);
    if (e.jobId) g.jobs.add(e.jobId);
    groups.set(key, g);
  }
  return [...groups].map(([key, g]) => ({ key, ...sumTokenUse(g.rows, pricing), jobs: g.jobs.size, ...(split ? { parts: tokenRollup(g.rows, split, facts, undefined, pricing, tag) } : {}) }))
    .sort((a, b) => b.costUsd - a.costUsd || a.key.localeCompare(b.key));
}

/**
 * A job's token use, as its page and `GET /api/jobs/:id/tokens` show it: totals, per model, and where it was read.
 * `waste`: its waste signals (part 4, `src/domain/token-waste.ts`), and `attribution`: its user, project and tags (issue #3021), which the route adds.
 */
export interface JobTokenView {
  /** Its own calls and the supporting calls made for it, apart and together (issue #3321), which the route adds. */
  calls?: import('./call-spend.ts').JobCallSpend;
  jobId: string; total: TokenTotals; models: (TokenTotals & { model: string })[]; sessions: number; machines: string[]; accounts: string[]; billingModes: import('./price-book.ts').BillingMode[]; first?: string; last?: string; waste?: import('./token-waste.ts').TokenWaste[]; attribution?: UsageAttribution }

/** One job's ledger rows as its view. */
export function jobTokenView(jobId: string, entries: readonly TokenLedgerEntry[], pricing: Pricing = SHIPPED_PRICING): JobTokenView {
  const firsts = entries.flatMap((e) => (e.first ? [e.first] : [])).sort(), lasts = entries.flatMap((e) => (e.last ? [e.last] : [])).sort();
  const distinct = (xs: (string | undefined)[]): string[] => [...new Set(xs.filter((x): x is string => x !== undefined))].sort();
  return {
    jobId, total: sumTokenUse(entries, pricing), sessions: new Set(entries.map((e) => e.session)).size,
    models: tokenRollup(entries, 'model', () => undefined, undefined, pricing).map(({ key, jobs: _, ...t }) => ({ model: key, ...t })),
    machines: distinct(entries.map((e) => e.machineId)), accounts: distinct(entries.map((e) => e.account)),
    billingModes: [...new Set(entries.map((e) => pricing.modeOf(e.account)))].sort(),
    ...(firsts[0] ? { first: firsts[0] } : {}), ...(lasts.length > 0 ? { last: lasts.at(-1)! } : {}),
  };
}
