// The check of a stdio MCP server on a machine (issue #3456 part 3, design.md "Shared tools attached to jobs"): its command
// and Node.js looked for, then the server started, asked for its tools over MCP, and stopped. Through the machine's own
// connection, as a print-mode turn runs: this machine, ssh, or a client target's `/turn`. In the sandbox a job's agent runs
// in (src/client/job-sandbox.ts), where the machine has bubblewrap, so a check reaches no more than a job. No secret is in
// it: a server that needs a vault secret is not started. The PATH is the shell's own, then the login shell's, as an agent in
// a pane gets that one.
import { randomUUID } from 'node:crypto';
import { SANDBOX_SUBDIR, sandboxCommand } from '../client/job-sandbox.ts';
import type { McpProbeFound, McpProbeSpec } from '../domain/mcp-health.ts';
import type { MachineSnapshot } from '../domain/types.ts';
import { clientTurn, type ClientTransport } from './client.ts';
import { commandOn, run } from './command.ts';
import { shellQuote, type SshAuth } from './ssh.ts';

/** How long the server may take to list its tools, and the whole check. */
const ANSWER_MS = 20_000;
const CHECK_MS = 45_000;
const FOUND = 'HOPPER_MCP_CHECK ';

/** Runs on the machine: its last argument is the spec. Kept in a raw template string: a dollar-brace in it is filled in here. */
const PROGRAM = String.raw`
import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
const spec = JSON.parse(process.argv.at(-1));
const runs = (p) => { try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch { return false; } };
const path = spec.env.PATH ?? process.env.PATH ?? '';
const command = spec.command.includes('/') ? runs(spec.command) : path.split(delimiter).some((d) => d && runs(join(d, spec.command)));
let child, stderr = '', stdout = '', told = false;
const tell = (found) => {
  if (told) return;
  told = true;
  if (child) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
  process.stdout.write('\n${FOUND}' + JSON.stringify({ node: process.version, command, ...found }) + '\n', () => process.exit(0));
};
const said = () => { const t = stderr.trim().slice(-300); return t ? ': ' + t : ''; };
if (!command || !spec.start) tell({});
else {
  child = spawn(spec.command, spec.args, { env: { ...process.env, ...spec.env }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  setTimeout(() => tell({ error: 'it did not list its tools within ${ANSWER_MS / 1000} s' + said() }), ${ANSWER_MS});
  child.on('error', (e) => tell({ error: 'it did not start: ' + e.message }));
  child.on('close', (code, signal) => tell({ error: 'it ended with ' + (signal ?? 'exit code ' + code) + ' before it listed its tools' + said() }));
  child.stdin.on('error', () => {});
  child.stderr.setEncoding('utf8').on('data', (c) => { stderr = (stderr + c).slice(-4000); });
  child.stdout.setEncoding('utf8').on('data', (c) => {
    stdout += c;
    for (let i; (i = stdout.indexOf('\n')) >= 0;) {
      const line = stdout.slice(0, i);
      stdout = stdout.slice(i + 1);
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m === null || (m.id !== 1 && m.id !== 2) || m.method) continue;
      if (m.error) return tell({ error: 'it refused: ' + String(m.error.message).slice(0, 300) });
      if (m.id === 1) { send({ method: 'notifications/initialized' }); send({ id: 2, method: 'tools/list' }); }
      else tell({ tools: (Array.isArray(m.result?.tools) ? m.result.tools : []).slice(0, 500).map((t) => String(t?.name).slice(0, 128)) });
    }
  });
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'hopper', version: '1.0.0' } } });
}
`;

/** The check as one `sh` script. Its scratch dir is its own, and goes when it ends. */
export function probeScript(spec: McpProbeSpec): string {
  const dir = `/tmp/hopper-mcp-check-${randomUUID()}`, q = shellQuote(dir), command = shellQuote(spec.command);
  const say = (json: string): string => `printf '\\n%s\\n' ${shellQuote(`${FOUND}${json}`)}`;
  return [
    `mkdir -m 700 ${q} || exit 1; trap 'rm -rf ${dir}' EXIT; cd ${q} || exit 1;`,
    // An interactive shell reads the terminal it is started on: only in a session of its own, for 5 seconds at most.
    `s=\${SHELL:-/bin/sh}; ask='printf "\\nHOPPER_PATH %s\\n" "$PATH"';`,
    'if command -v setsid >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then p=$(setsid -w timeout 5 "$s" -lic "$ask" </dev/null 2>/dev/null); else p=$("$s" -lc "$ask" </dev/null 2>/dev/null); fi;',
    'p=$(printf "%s\\n" "$p" | sed -n "s/^HOPPER_PATH //p" | tail -n 1); PATH=$PATH${p:+:$p}; export PATH;',
    `if ! command -v node >/dev/null 2>&1; then if command -v ${command} >/dev/null 2>&1; then ${say('{"noNode":true,"command":true}')}; else ${say('{"noNode":true,"command":false}')}; fi; exit 0; fi;`,
    `case $( { ${sandboxCommand(dir)}; } 2>/dev/null) in *hopper-sandbox-on) w=${shellQuote(`${dir}/${SANDBOX_SUBDIR}/run`)};; *hopper-sandbox-none) w=;; *) ${say('{"problem":"the sandbox could not be set up"}')}; exit 0;; esac;`,
    `\${w:+"$w"} node --input-type=module -e ${shellQuote(PROGRAM)} ${shellQuote(JSON.stringify(spec))} </dev/null`,
  ].join(' ');
}

/** The finding in what the script printed; undefined: none. */
function foundIn(stdout: string): McpProbeFound | undefined {
  const line = stdout.split('\n').findLast((l) => l.startsWith(FOUND));
  if (!line) return undefined;
  try { return JSON.parse(line.slice(FOUND.length)) as McpProbeFound; } catch { return undefined; }
}

export interface McpProbeHost {
  sshAuth: () => SshAuth; sshControlDir: string;
  /** Over the daemon's environment for what runs on this machine: the user's CLI config dirs. */
  userEnv: Readonly<Record<string, string>>;
  client(machine: string): ClientTransport | undefined;
}

/** The check of `spec` on `m`. Never throws: a check that could not run is a `problem`. */
export async function probeMcpServer(host: McpProbeHost, m: MachineSnapshot, spec: McpProbeSpec, signal: AbortSignal): Promise<McpProbeFound> {
  const script = probeScript(spec);
  try {
    let out: { stdout: string; stderr: string } | 'aborted' | 'timeout';
    if (m.client) {
      const t = host.client(m.id);
      if (!t?.link()) return { problem: 'its client is not dialled in' };
      const r = await clientTurn(t, script, CHECK_MS, signal);
      out = r.timedOut ? 'timeout' : r;
    } else {
      const [file, args] = commandOn(m, ['sh', '-c', script], { sshAuth: host.sshAuth, sshControlDir: host.sshControlDir });
      out = await run(file, args, CHECK_MS, signal, host.userEnv);
    }
    if (out === 'aborted') return { problem: 'the hopper stopped it' };
    if (out === 'timeout') return { problem: `it did not end within ${CHECK_MS / 1000} s` };
    return foundIn(out.stdout) ?? { problem: `it said nothing: ${out.stderr.trim().slice(-300) || 'no error text'}` };
  } catch (e) {
    return { problem: (e as Error).message.slice(0, 300) };
  }
}
