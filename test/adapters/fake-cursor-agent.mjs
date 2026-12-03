#!/usr/bin/env node
/* global process, setInterval */
// A stand-in `cursor-agent` (Cursor's CLI agent) in print mode. Appends its argv, cwd and the
// environment the hopper sets to cursor-calls.jsonl in $FAKE_CURSOR_DIR, then answers as
// `cursor-agent -p --output-format stream-json` does (issue #3019 part 8): JSON events, one per line — the `system` init,
// the user's text, the assistant's message — and last one result object. The reply is
// $FAKE_CURSOR_REPLY; $FAKE_CURSOR_MODE `exit1` fails as an unauthenticated CLI does, `error` answers
// an error result, `hang` never answers. $FAKE_CURSOR_REPLIES (a JSON array) gives the reply of each
// call in turn, counted in cursor-calls.jsonl; past its end the last one. Like the real one, it keeps the chat in
// <config dir>/chats/<md5 of its cwd> (issue #474: a draft removes it) and its project data under $CURSOR_DATA_DIR.
// $FAKE_CURSOR_USAGE (a JSON object) is the result's `usage`, as cursor-agent 2026.10 and later print the turn's tokens.
// $FAKE_CURSOR_CALLS (a JSON array of { id, usage, tools?, at? }) are the turn's model calls: with
// CURSOR_EMIT_MODEL_CALL_USAGE=1 (cursor-agent 2026.11.05 and later), each prints its `tool_call` lines and then one
// `usage` line of subtype `model_call`, as the real CLI does.
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const argv = process.argv.slice(2);
appendFileSync(join(process.env.FAKE_CURSOR_DIR, 'cursor-calls.jsonl'), JSON.stringify({
  argv, cwd: process.cwd(), env: { TMPDIR: process.env.TMPDIR, HOPPER_JOB_ID: process.env.HOPPER_JOB_ID, HOPPER_REPO: process.env.HOPPER_REPO, HOPPER_URL: process.env.HOPPER_URL, CURSOR_DATA_DIR: process.env.CURSOR_DATA_DIR, CURSOR_EMIT_MODEL_CALL_USAGE: process.env.CURSOR_EMIT_MODEL_CALL_USAGE },
}) + '\n');
if (process.env.FAKE_CURSOR_KEEP) {
  const config = process.env.CURSOR_CONFIG_DIR || (process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, 'cursor') : join(homedir(), '.cursor'));
  const chat = join(config, 'chats', createHash('md5').update(process.cwd()).digest('hex'));
  mkdirSync(chat, { recursive: true });
  writeFileSync(join(chat, 'store.db'), 'chat');
  const data = join(process.env.CURSOR_DATA_DIR || join(homedir(), '.cursor'), 'projects', 'run');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'worker.log'), 'log');
}
const mode = process.env.FAKE_CURSOR_MODE ?? 'ok';
if (mode === 'hang') setInterval(() => {}, 1000);
else if (mode === 'exit1') {
  process.stderr.write("Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.\n");
  process.exit(1);
} else {
  const resumed = argv.indexOf('--resume');
  const replies = process.env.FAKE_CURSOR_REPLIES ? JSON.parse(process.env.FAKE_CURSOR_REPLIES) : undefined;
  const calls = readFileSync(join(process.env.FAKE_CURSOR_DIR, 'cursor-calls.jsonl'), 'utf8').trim().split('\n').length;
  const session = resumed >= 0 ? argv[resumed + 1] : 'chat-1';
  const text = replies ? replies[Math.min(calls, replies.length) - 1] : (process.env.FAKE_CURSOR_REPLY ?? '');
  const line = (event) => process.stdout.write(JSON.stringify(event) + '\n');
  // The init line names the model by its display name only: the one --model asks for, as a display name, else Auto.
  const asked = argv.indexOf('--model'), display = asked >= 0 ? argv[asked + 1].replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'Auto';
  line({ type: 'system', subtype: 'init', apiKeySource: 'login', cwd: process.cwd(), session_id: session, model: display, permissionMode: 'default' });
  line({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: argv.at(-1) }] }, session_id: session });
  const modelCalls = process.env.FAKE_CURSOR_CALLS ? JSON.parse(process.env.FAKE_CURSOR_CALLS) : [];
  for (const c of modelCalls) {
    for (let i = 0; i < (c.tools ?? 0); i += 1) {
      const call = { type: 'tool_call', call_id: `${c.id}-t${i}`, tool_call: { readToolCall: { args: { path: 'a.txt' } } }, model_call_id: c.id, session_id: session };
      line({ ...call, subtype: 'started', timestamp_ms: c.at ?? Date.now() });
      line({ ...call, subtype: 'completed', timestamp_ms: c.at ?? Date.now() });
    }
    if (process.env.CURSOR_EMIT_MODEL_CALL_USAGE === '1') line({ type: 'usage', subtype: 'model_call', model_call_id: c.id, usage: c.usage, session_id: session, timestamp_ms: c.at ?? Date.now() });
  }
  line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, session_id: session, timestamp_ms: Date.now() });
  line({
    type: 'result', subtype: mode === 'error' ? 'error' : 'success', is_error: mode === 'error', duration_ms: 5, duration_api_ms: 5,
    result: text, session_id: session, request_id: 'r-1',
    ...(process.env.FAKE_CURSOR_USAGE ? { usage: JSON.parse(process.env.FAKE_CURSOR_USAGE) } : {}),
  });
}
