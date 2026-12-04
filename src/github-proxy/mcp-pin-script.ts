// MCP tool pinning at the job (issue #3176 part 8, design.md "MCP tool pinning"). With the `toolPinning` security control
// on for a job, each stdio server of its MCP config runs behind `hopper-mcp-pin`: a gateway between the agent and the
// server, on the job's machine. It passes MCP's stdio messages (one JSON-RPC message a line) both ways, and holds the
// server's tools to their pins. In each `tools/list` answer, a tool whose hash is not its pin (or that has no pin) is left
// out; a `tools/call` of a tool the gateway did not see listed with its pin is refused with an error, and never reaches the
// server. A tool's hash: SHA-256, in hex, of the tool's definition as the server lists it (its name, description, input
// schema and every other field), as JSON with its keys sorted. Kept in the job's credentials dir beside its MCP config
// (HOPPER_MCP_CONFIG), a Node module with no dependency, as `hopper-heavy`'s client.
//   node mcp-pin.mjs SERVER PINS COMMAND [ARGS...]   the gateway: PINS is the server's pins, `{ "<tool>": "<hash>" }`, as JSON
//   node mcp-pin.mjs --list COMMAND [ARGS...]        prints the server's tools and their hashes, as pins, for an admin

/** The client under the job's credentials dir, beside `hopper/mcp.json`. */
export const MCP_PIN_CLIENT_FILE = 'hopper/mcp-pin.mjs';

/** The client. No backtick and no dollar-brace in it: it is kept in a template string. */
export const MCP_PIN_CLIENT = String.raw`// hopper-mcp-pin (issue #3176 part 8): an MCP server's tools held to their pinned hashes.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';

const say = (line) => process.stderr.write('hopper-mcp-pin: ' + line + '\n');
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
const hashOf = (tool) => createHash('sha256').update(JSON.stringify(sorted(tool))).digest('hex');
const argv = process.argv.slice(2);

function serve(command, args) {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  child.on('error', (e) => { say('the server did not start: ' + e.message); process.exit(1); });
  return child;
}

async function list(command, args) {
  const child = serve(command, args);
  const out = createInterface({ input: child.stdout });
  const waiting = new Map();
  out.on('line', (line) => { let m; try { m = JSON.parse(line); } catch { return; } const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } });
  let next = 0;
  const ask = (method, params) => new Promise((resolve) => { const id = ++next; waiting.set(id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const timer = setTimeout(() => { say('the server did not answer in 30 s'); child.kill(); process.exit(1); }, 30000);
  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'hopper-mcp-pin', version: '1' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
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
  child.kill();
}

function gate(server, pins, command, args) {
  const child = serve(command, args);
  const listing = new Set();
  const verified = new Set();
  const key = (id) => JSON.stringify(id);
  const send = (stream, m) => { if (m !== undefined) stream.write(JSON.stringify(m) + '\n'); };
  const each = (m, one) => Array.isArray(m) ? (() => { const r = m.map(one).filter((x) => x !== undefined); return r.length ? r : undefined; })() : one(m);
  const fromAgent = (m) => {
    if (m && m.method === 'tools/list' && m.id !== undefined) listing.add(key(m.id));
    if (m && m.method === 'tools/call' && m.id !== undefined && !verified.has(m.params?.name)) {
      say('refused a call of tool ' + JSON.stringify(m.params?.name) + ' of server ' + server + ': not listed with its pin');
      send(process.stdout, { jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'hopper: tool ' + String(m.params?.name) + ' of server ' + server + ' is not pinned, or no longer matches its pin: refused' } });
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
      else { verified.delete(tool?.name); say('left out tool ' + JSON.stringify(tool?.name) + ' of server ' + server + ': hash ' + hash + (Object.hasOwn(pins, tool?.name) ? ' is not its pin' : ', no pin')); }
      return ok;
    });
    return { ...m, result: { ...m.result, tools } };
  };
  const pipe = (input, output, step) => createInterface({ input }).on('line', (line) => {
    if (!line.trim()) return;
    let m;
    try { m = JSON.parse(line); } catch { say('dropped a line that is not JSON'); return; }
    send(output, each(m, step));
  });
  pipe(process.stdin, child.stdin, (m) => fromAgent(m)).on('close', () => child.stdin.end());
  pipe(child.stdout, process.stdout, fromServer);
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
}

if (argv[0] === '--list' && argv.length > 1) await list(argv[1], argv.slice(2));
else if (argv.length >= 3) {
  let pins;
  try { pins = JSON.parse(argv[1]); } catch { say('the pins are not JSON'); process.exit(2); }
  if (!pins || typeof pins !== 'object' || Array.isArray(pins)) { say('the pins are not an object'); process.exit(2); }
  gate(argv[0], pins, argv[2], argv.slice(3));
} else { say('usage: node mcp-pin.mjs SERVER PINS COMMAND [ARGS...] | --list COMMAND [ARGS...]'); process.exit(2); }
`;
