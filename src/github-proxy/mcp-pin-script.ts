// MCP tool pinning at the job (issue #3176 parts 8 and 13, design.md "MCP tool pinning"). With the `toolPinning` security
// control on for a job, each pinnable server of its MCP config runs behind `hopper-mcp-pin`: a gateway between the agent
// and the server, on the job's machine. To the agent it is a stdio MCP server (one JSON-RPC message a line). To a local
// server it passes the same stdio messages; to a remote one (part 13) it speaks MCP's Streamable HTTP: each message a POST
// to the server's URL, its answer JSON or an event stream, the server's session id sent back, no redirect followed. It
// holds the server's tools to their pins. In each `tools/list` answer, a tool whose hash is not its pin (or that has no pin)
// is left out; a `tools/call` of a tool the gateway did not see listed with its pin is refused with an error, and never
// reaches the server. A tool's hash: SHA-256, in hex, of the tool's definition as the server lists it (its name,
// description, input schema and every other field), as JSON with its keys sorted. Kept in the job's credentials dir beside
// its MCP config (HOPPER_MCP_CONFIG), a Node module with no dependency, as `hopper-heavy`'s client. Part 14: each tool it
// left out or refused it tells the hopper once, with the job's proxy token (`POST /job/mcp-pin`, src/http/job-mcp-pin.ts).
// Part 15: a remote server with secrets is reached at the hopper's relay (`--relay URL`, src/http/job-mcp.ts), each request
// with the job's proxy token from HOPPER_TOKEN_FILE; the hopper adds the secrets, so the job never holds one. Part 16: a
// remote server over MCP's legacy SSE transport (`--sse URL`): one GET stream from the URL, whose first `endpoint` event
// names where each message is POSTed (the same origin only), and whose `message` events are the server's answers.
//   node mcp-pin.mjs SERVER PINS COMMAND [ARGS...]   the gateway for a local server: PINS is its pins, `{ "<tool>": "<hash>" }`
//   node mcp-pin.mjs SERVER PINS --url URL           the gateway for a remote server (Streamable HTTP)
//   node mcp-pin.mjs SERVER PINS --relay URL         the same, through the hopper's relay, with the job's token
//   node mcp-pin.mjs SERVER PINS --sse URL           the gateway for a remote server (legacy SSE)
//   node mcp-pin.mjs --list COMMAND [ARGS...] | --list --url URL | --list --sse URL   prints the server's tools and their hashes, as pins

/** The client under the job's credentials dir, beside `hopper/mcp.json`. */
export const MCP_PIN_CLIENT_FILE = 'hopper/mcp-pin.mjs';

/** The client. No backtick and no dollar-brace in it: it is kept in a template string. */
export const MCP_PIN_CLIENT = String.raw`// hopper-mcp-pin (issue #3176 parts 8, 13, 14, 15 and 16): an MCP server's tools held to their pinned hashes.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const say = (line) => process.stderr.write('hopper-mcp-pin: ' + line + '\n');
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
const hashOf = (tool) => createHash('sha256').update(JSON.stringify(sorted(tool))).digest('hex');
const argv = process.argv.slice(2);

// Part 14: each tool left out or refused is told to the hopper once (POST /job/mcp-pin), so the job's timeline shows it.
// With no HOPPER_URL or HOPPER_TOKEN_FILE, or a hopper that cannot be asked, it is said on stderr only: the gate holds either way.
const told = new Set();
function tell(server, kind, tool, hash) {
  const base = process.env.HOPPER_URL, tokenFile = process.env.HOPPER_TOKEN_FILE;
  const name = typeof tool === 'string' && /^[A-Za-z0-9_.\/-]{1,128}$/.test(tool) ? tool : undefined;
  const key = JSON.stringify([kind, name ?? null, hash ?? null]);
  if (!base || !tokenFile || told.has(key)) return;
  told.add(key);
  let token;
  try { token = readFileSync(tokenFile, 'utf8').trim(); } catch (e) { say('cannot read the job token: ' + e.message); return; }
  const body = { server, kind, ...(name ? { tool: name } : {}), ...(hash ? { hash } : {}) };
  fetch(new URL('/job/mcp-pin', base), { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10000) })
    .then(async (res) => { if (!res.ok) say('the hopper did not record it: ' + (await res.text()).trim()); else await res.body?.cancel(); })
    .catch((e) => say('the hopper cannot be reached to record it: ' + (e.cause?.message ?? e.message)));
}
const lines = (input, take) => createInterface({ input }).on('line', (line) => {
  if (!line.trim()) return;
  let m;
  try { m = JSON.parse(line); } catch { say('dropped a line that is not JSON'); return; }
  take(m);
});

// A local server: its stdio.
function stdioServer(command, args) {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  child.on('error', (e) => { say('the server did not start: ' + e.message); process.exit(1); });
  return {
    send: (m) => child.stdin.write(JSON.stringify(m) + '\n'),
    onMessage: (take) => lines(child.stdout, take),
    end: () => child.stdin.end(),
    stop: () => child.kill(),
    onExit: (done) => child.on('exit', (code, signal) => done(code ?? (signal ? 1 : 0))),
    kill: (s) => child.kill(s),
  };
}

// Each event of a server-sent event stream: its name (message when it names none) and its data.
async function* events(body) {
  const decoder = new TextDecoder();
  let buf = '', data = [], event = 'message';
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (line === '') { if (data.length) yield { event, data: data.join('\n') }; data = []; event = 'message'; }
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      else if (line.startsWith('event:')) event = line.slice(6).trim() || 'message';
    }
  }
  if (data.length) yield { event, data: data.join('\n') };
}

// A remote server: MCP's Streamable HTTP. Each message one POST; the answer JSON, an event stream, or 202 with none.
// With relay, the hopper's relay: the job's token on each request, read from its token file then.
function httpServer(url, relay) {
  let session, version, take = () => {}, exit = () => {};
  const inits = new Set(), pending = new Set();
  const requests = (m) => [m].flat().filter((r) => r && r.method !== undefined && r.id !== undefined);
  const failed = (m, why) => { for (const r of requests(m)) take({ jsonrpc: '2.0', id: r.id, error: { code: -32603, message: 'hopper: ' + why } }); };
  const token = () => {
    if (!relay) return {};
    try { return { 'x-hopper-job-token': readFileSync(process.env.HOPPER_TOKEN_FILE ?? '', 'utf8').trim() }; } catch (e) { say('cannot read the job token: ' + e.message); return {}; }
  };
  const headers = () => ({ 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...token(), ...(session ? { 'mcp-session-id': session } : {}), ...(version ? { 'mcp-protocol-version': version } : {}) });
  const answer = (text) => {
    let m;
    try { m = JSON.parse(text); } catch { say('dropped an answer that is not JSON'); return; }
    for (const one of [m].flat()) if (one && one.id !== undefined && inits.has(JSON.stringify(one.id))) { inits.delete(JSON.stringify(one.id)); version = one.result?.protocolVersion ?? version; }
    take(m);
  };
  async function post(m) {
    for (const r of requests(m)) if (r.method === 'initialize') inits.add(JSON.stringify(r.id));
    const res = await fetch(url, { method: 'POST', headers: headers(), body: JSON.stringify(m), redirect: 'error' });
    session = res.headers.get('mcp-session-id') ?? session;
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok) { await res.body?.cancel(); failed(m, 'the remote server answered HTTP ' + res.status); return; }
    if (type.includes('text/event-stream') && res.body) { for await (const e of events(res.body)) answer(e.data); }
    else if (type.includes('application/json')) answer(await res.text());
    else await res.body?.cancel();
  }
  const close = async (code) => {
    await Promise.allSettled([...pending]);
    if (session) await fetch(url, { method: 'DELETE', headers: headers(), redirect: 'error' }).catch(() => undefined);
    exit(code);
  };
  return {
    send: (m) => {
      const p = post(m).catch((e) => failed(m, 'the remote server did not answer: ' + (e.cause?.message ?? e.message))).finally(() => pending.delete(p));
      pending.add(p);
    },
    onMessage: (t) => { take = t; },
    end: () => { void close(0); },
    stop: () => close(0),
    onExit: (done) => { exit = done; },
    kill: () => { void close(1); },
  };
}

// A remote server over MCP's legacy SSE transport (part 16). One GET stream from the URL: its first endpoint event names
// where each message goes, as one POST; the server's answers are the stream's message events. The endpoint must be of the
// URL's own origin: a server cannot send the job's messages to another host. No redirect is followed. When the stream
// cannot open or ends, the gateway stops: the agent sees its server end.
function sseServer(url) {
  const origin = new URL(url).origin, stream = new AbortController(), queued = [], pending = new Set();
  let endpoint, stopped = false, take = () => {}, exit = (code) => process.exit(code);
  const requests = (m) => [m].flat().filter((r) => r && r.method !== undefined && r.id !== undefined);
  const failed = (m, why) => { for (const r of requests(m)) take({ jsonrpc: '2.0', id: r.id, error: { code: -32603, message: 'hopper: ' + why } }); };
  const gone = (why) => { if (stopped) return; stopped = true; say(why); stream.abort(); exit(1); };
  const answer = (text) => { let m; try { m = JSON.parse(text); } catch { say('dropped an answer that is not JSON'); return; } take(m); };
  async function post(m) {
    const res = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(m), redirect: 'error' });
    await res.body?.cancel();
    if (!res.ok) failed(m, 'the remote server answered HTTP ' + res.status);
  }
  const send = (m) => {
    if (!endpoint) { queued.push(m); return; }
    const p = post(m).catch((e) => failed(m, 'the remote server did not answer: ' + (e.cause?.message ?? e.message))).finally(() => pending.delete(p));
    pending.add(p);
  };
  (async () => {
    const res = await fetch(url, { headers: { accept: 'text/event-stream' }, redirect: 'error', signal: stream.signal });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/event-stream') || !res.body) { await res.body?.cancel(); gone('the remote server did not open an event stream: HTTP ' + res.status); return; }
    for await (const e of events(res.body)) {
      if (e.event === 'endpoint' && !endpoint) {
        let to;
        try { to = new URL(e.data.trim(), url); } catch { gone('the remote server named an endpoint that is no URL'); return; }
        if (to.origin !== origin) { gone('the remote server named an endpoint of another origin: ' + to.origin); return; }
        endpoint = to.href;
        for (const m of queued.splice(0)) send(m);
      } else if (e.event === 'message') answer(e.data);
    }
    gone('the remote server ended its event stream');
  })().catch((e) => gone('the remote server cannot be reached: ' + (e.cause?.message ?? e.message)));
  const close = async () => { stopped = true; await Promise.allSettled([...pending]); stream.abort(); };
  return {
    send,
    onMessage: (t) => { take = t; },
    end: () => { void close().then(() => exit(0)); },
    stop: close,
    onExit: (done) => { exit = done; },
    kill: () => { void close().then(() => exit(1)); },
  };
}

const remote = { '--url': (u) => httpServer(u, false), '--relay': (u) => httpServer(u, true), '--sse': (u) => sseServer(u) };
const serverOf = (args) => Object.hasOwn(remote, args[0]) && args.length === 2 ? remote[args[0]](args[1]) : stdioServer(args[0], args.slice(1));

async function list(server) {
  const waiting = new Map();
  server.onMessage((m) => { const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } });
  let next = 0;
  const ask = (method, params) => new Promise((resolve) => { const id = ++next; waiting.set(id, resolve); server.send({ jsonrpc: '2.0', id, method, params }); });
  const timer = setTimeout(() => { say('the server did not answer in 30 s'); process.exit(1); }, 30000);
  const init = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'hopper-mcp-pin', version: '1' } });
  if (init.error) { say('initialize failed: ' + JSON.stringify(init.error)); process.exit(1); }
  server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const pins = {};
  let cursor;
  do {
    const m = await ask('tools/list', cursor === undefined ? {} : { cursor });
    if (m.error) { say('tools/list failed: ' + JSON.stringify(m.error)); process.exit(1); }
    for (const tool of m.result?.tools ?? []) pins[tool.name] = hashOf(tool);
    cursor = m.result?.nextCursor;
  } while (cursor);
  clearTimeout(timer);
  process.stdout.write(JSON.stringify(sorted(pins), null, 2) + '\n');
  await server.stop();
}

function gate(name, pins, server) {
  const listing = new Set();
  const verified = new Set();
  const key = (id) => JSON.stringify(id);
  const send = (out, m) => { if (m !== undefined) out(m); };
  const toAgent = (m) => process.stdout.write(JSON.stringify(m) + '\n');
  const each = (m, one) => Array.isArray(m) ? (() => { const r = m.map(one).filter((x) => x !== undefined); return r.length ? r : undefined; })() : one(m);
  const fromAgent = (m) => {
    if (m && m.method === 'tools/list' && m.id !== undefined) listing.add(key(m.id));
    if (m && m.method === 'tools/call' && m.id !== undefined && !verified.has(m.params?.name)) {
      say('refused a call of tool ' + JSON.stringify(m.params?.name) + ' of server ' + name + ': not listed with its pin');
      tell(name, 'refused', m.params?.name);
      toAgent({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'hopper: tool ' + String(m.params?.name) + ' of server ' + name + ' is not pinned, or no longer matches its pin: refused' } });
      return undefined;
    }
    return m;
  };
  const fromServer = (m) => {
    if (!m || m.method !== undefined || !listing.has(key(m.id))) return m;
    listing.delete(key(m.id));
    if (!Array.isArray(m.result?.tools)) return m;
    const tools = m.result.tools.filter((tool) => {
      const hash = hashOf(tool), ok = typeof tool?.name === 'string' && Object.hasOwn(pins, tool.name) && pins[tool.name] === hash;
      if (ok) verified.add(tool.name);
      else { verified.delete(tool?.name); say('left out tool ' + JSON.stringify(tool?.name) + ' of server ' + name + ': hash ' + hash + (Object.hasOwn(pins, tool?.name) ? ' is not its pin' : ', no pin')); tell(name, 'left_out', tool?.name, hash); }
      return ok;
    });
    return { ...m, result: { ...m.result, tools } };
  };
  server.onMessage((m) => send(toAgent, each(m, fromServer)));
  server.onExit((code) => process.exit(code));
  lines(process.stdin, (m) => send(server.send, each(m, fromAgent))).on('close', () => server.end());
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => server.kill(s));
}

if (argv[0] === '--list' && argv.length > 1) await list(serverOf(argv.slice(1)));
else if (argv.length >= 3) {
  let pins;
  try { pins = JSON.parse(argv[1]); } catch { say('the pins are not JSON'); process.exit(2); }
  if (!pins || typeof pins !== 'object' || Array.isArray(pins)) { say('the pins are not an object'); process.exit(2); }
  gate(argv[0], pins, serverOf(argv.slice(2)));
} else { say('usage: node mcp-pin.mjs SERVER PINS (COMMAND [ARGS...] | --url URL | --relay URL | --sse URL) | --list (COMMAND [ARGS...] | --url URL | --sse URL)'); process.exit(2); }
`;
