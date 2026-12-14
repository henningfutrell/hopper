// The dialogue of one call the model proxy carried (issue #3319 part 3, design.md "Agent-call records: the job agents"), for
// its agent-call record: the call's new input (the request's last message: the user's text or the tool results the
// harness sends back) as its prompt, and what the model answered (its text, and the tools it called) as one turn. Only the
// record keeps it, scrubbed as every record is; the usage event stays counts and identifiers only (src/domain/model-proxy.ts).
// Anthropic's Messages API and OpenAI's Responses and Chat Completions APIs. Pure.
import type { ProxyProvider } from './model-proxy.ts';
import { TRANSCRIPT_TEXT_MAX, TRANSCRIPT_TOOL_MAX, type TranscriptPart } from './transcript.ts';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const cut = (t: string, max: number): string => (t.length > max ? t.slice(0, max) : t);

function parse(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

/** The text of a content value: a string, or the text of its blocks (`text`, `input_text`, `output_text`, a tool result's content). */
function contentText(v: unknown): string {
  if (typeof v === 'string') return v;
  return arr(v).map((b) => {
    const x = obj(b);
    if (typeof x.text === 'string') return x.text;
    if (x.type === 'tool_result') return `[tool result] ${contentText(x.content)}`;
    if (x.type === 'function_call_output') return `[tool result] ${contentText(x.output)}`;
    return '';
  }).filter((t) => t !== '').join('\n');
}

/** The call's new input: the last message (or input item) of the request, as text; empty when the body is no JSON the proxy reads. */
export function proxiedPrompt(body: Buffer | undefined): string {
  const r = obj(body && body.length ? parse(body.toString('utf8')) : undefined);
  if (typeof r.input === 'string') return cut(r.input, TRANSCRIPT_TEXT_MAX);
  const items = Array.isArray(r.input) ? r.input : arr(r.messages);
  const last = obj(items.at(-1));
  if (last.type === 'function_call_output') return cut(`[tool result] ${contentText(last.output)}`, TRANSCRIPT_TEXT_MAX);
  return cut(contentText(last.content), TRANSCRIPT_TEXT_MAX);
}

/** The JSON objects of an answer: each `data:` line of a server-sent event stream, else the body as one JSON value. */
function objectsOf(body: string): Json[] {
  if (!/^\s*(event|data|id|retry|:)/.test(body)) { const one = parse(body); return one && typeof one === 'object' ? [one as Json] : []; }
  return body.split('\n').filter((l) => l.startsWith('data:')).flatMap((l) => { const one = parse(l.slice(5).trim()); return one && typeof one === 'object' ? [one as Json] : []; });
}

const tool = (id: string, name: string, input: string): TranscriptPart => ({ kind: 'tool', id, name, title: name, input: cut(input, TRANSCRIPT_TOOL_MAX) });

/** Anthropic: the text blocks and tool uses, streamed (`content_block_*`) or in one message. */
function anthropicParts(objects: readonly Json[]): TranscriptPart[] {
  const blocks: { type: string; text: string; id: string; name: string }[] = [];
  for (const o of objects) {
    if (o.type === 'message') for (const b of arr(o.content)) { const x = obj(b); blocks.push({ type: str(x.type), text: x.type === 'tool_use' ? JSON.stringify(x.input ?? {}) : str(x.text), id: str(x.id), name: str(x.name) }); }
    if (o.type === 'content_block_start') { const x = obj(o.content_block); blocks[Number(o.index) || 0] = { type: str(x.type), text: str(x.text), id: str(x.id), name: str(x.name) }; }
    if (o.type === 'content_block_delta') {
      const b = blocks[Number(o.index) || 0], d = obj(o.delta);
      if (b) b.text += str(d.text) + str(d.partial_json);
    }
  }
  return blocks.flatMap((b): TranscriptPart[] => {
    if (!b) return [];
    if (b.type === 'tool_use') return [tool(b.id, b.name, b.text)];
    return b.type === 'text' && b.text ? [{ kind: 'text', text: cut(b.text, TRANSCRIPT_TEXT_MAX) }] : [];
  });
}

/** OpenAI: the Responses API's output (its completed response, else its text deltas), or the Chat Completions API's choices. */
function openaiParts(objects: readonly Json[]): TranscriptPart[] {
  const done = objects.map((o) => (o.type === 'response.completed' ? obj(o.response) : o.object === 'response' ? o : undefined)).filter((r) => r !== undefined).at(-1);
  if (done) {
    return arr(done.output).flatMap((item): TranscriptPart[] => {
      const x = obj(item);
      if (x.type === 'message') { const text = contentText(x.content); return text ? [{ kind: 'text', text: cut(text, TRANSCRIPT_TEXT_MAX) }] : []; }
      if (typeof x.type === 'string' && x.type.endsWith('_call')) return [tool(str(x.call_id) || str(x.id), str(x.name) || x.type, str(x.arguments) || JSON.stringify(x.input ?? x.action ?? {}))];
      return [];
    });
  }
  let text = '';
  const calls = new Map<number, { id: string; name: string; args: string }>();
  for (const o of objects) {
    if (o.type === 'response.output_text.delta') text += str(o.delta);
    for (const c of arr(o.choices)) {
      const m = { ...obj(obj(c).message), ...obj(obj(c).delta) };
      text += str(m.content);
      for (const t of arr(m.tool_calls)) {
        const x = obj(t), f = obj(x.function), at = typeof x.index === 'number' ? x.index : calls.size;
        const was = calls.get(at) ?? { id: '', name: '', args: '' };
        calls.set(at, { id: was.id || str(x.id), name: was.name || str(f.name), args: was.args + str(f.arguments) });
      }
    }
  }
  return [...(text ? [{ kind: 'text' as const, text: cut(text, TRANSCRIPT_TEXT_MAX) }] : []), ...[...calls.values()].map((t) => tool(t.id, t.name, t.args))];
}

/** What the model answered in one call: its text and its tool calls, as transcript parts. None when its answer is no JSON the proxy reads. */
export function proxiedAnswer(provider: ProxyProvider, body: string): TranscriptPart[] {
  const objects = objectsOf(body);
  return provider === 'anthropic' ? anthropicParts(objects) : openaiParts(objects);
}
