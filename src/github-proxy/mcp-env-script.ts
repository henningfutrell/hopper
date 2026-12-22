// The launcher of a stdio MCP server that has an environment (issue #3456 part 2, design.md "Shared tools attached to
// jobs"): what a job's agent starts in place of the server. It reads the server's variables from the file beside it
// (`hopper/mcp-env.json`: plain values, and the names of vault secrets), asks the vault's helper (`$HOPPER_SECRET get NAME`)
// for each secret, and starts the server with them. So no value is in the agent's config, its arguments or its own
// environment. A secret in a file: mode 600, in a directory of its own under TMPDIR, removed when the server ends (a kill
// that cannot be caught leaves it to the job's reap). A secret the vault refuses starts no server, and its reason is on
// stderr, where the agent shows why the server failed.
//   node mcp-env.mjs SERVER COMMAND [ARGS...]

/** The launcher. No backtick and no dollar-brace in it: it is kept in a template string. */
export const MCP_ENV_CLIENT = String.raw`// hopper-mcp-env (issue #3456): starts a stdio MCP server with its variables, secrets and files.
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';

const [server, command, ...args] = process.argv.slice(2);
const fail = (why) => { process.stderr.write('hopper-mcp-env: server ' + server + ' did not start: ' + why + '\n'); process.exit(1); };
let dir, child;
process.on('exit', () => { if (dir) rmSync(dir, { recursive: true, force: true }); });
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { if (child) child.kill(s); else process.exit(1); });

const helper = process.env.HOPPER_SECRET;
const asked = new Map();
const secret = (name) => {
  if (!asked.has(name)) asked.set(name, new Promise((resolve, reject) => {
    if (!helper) { reject(new Error('it needs the vault secret ' + name + ', and the vault gives a secret only to a job on a box of a sandbox template')); return; }
    execFile(helper, ['get', name], { encoding: 'utf8', maxBuffer: 1048576 }, (e, stdout, stderr) => { if (e) reject(new Error('vault secret ' + name + ': ' + (stderr.trim() || 'the vault helper failed'))); else resolve(stdout); });
  }));
  return asked.get(name);
};

try {
  const spec = JSON.parse(readFileSync(new URL('mcp-env.json', import.meta.url), 'utf8'))[server];
  if (!spec) throw new Error('the job has no environment for it');
  const env = Object.fromEntries(await Promise.all(Object.entries(spec).map(async ([name, v]) => {
    if (v.file === undefined) return [name, v.secret === undefined ? v.value : await secret(v.secret)];
    const text = await secret(v.file);
    dir ??= mkdtempSync(join(tmpdir(), 'hopper-mcp-env-'));
    const path = join(dir, name);
    writeFileSync(path, text, { mode: 0o600 });
    return [name, path];
  })));
  child = spawn(command, args, { stdio: 'inherit', env: { ...process.env, ...env } });
  child.on('error', (e) => fail(e.message));
  child.on('exit', (code, signal) => process.exit(code ?? 128 + (constants.signals[signal] ?? 0)));
} catch (e) { fail(e.message); }
`;
