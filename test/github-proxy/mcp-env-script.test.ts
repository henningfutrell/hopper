// Issue #3456 part 2: `hopper-mcp-env`, the launcher of a stdio MCP server that has an environment, run as the job's config
// starts it, with a stand-in for the vault's helper. The secrets reach the server process only: its variables, and files of
// mode 600 that go when it ends. A secret the vault refuses starts no server, and says why.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MCP_ENV_CLIENT_FILE, MCP_ENV_CLIENT_VARIABLE, MCP_ENV_FILE, type McpEnv } from '../../src/domain/mcp-env.ts';
import { MCP_ATTACH_FILE, jobMcpConfig } from '../../src/domain/mcp-registry.ts';
import { MCP_ENV_CLIENT } from '../../src/github-proxy/mcp-env-script.ts';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

// The server says what it sees in one line, then ends with its input.
const SERVER = `const fs = require('node:fs'); const f = process.env.CREDENTIALS;
process.stdout.write(JSON.stringify({ key: process.env.KEY, plain: process.env.PLAIN, file: f, text: f && fs.readFileSync(f, 'utf8'), mode: f && (fs.statSync(f).mode & 0o777).toString(8), args: process.argv.slice(1) }) + '\\n');
process.stdin.resume(); process.stdin.on('end', () => process.exit(7));`;

function launch(env: McpEnv, helper: string | undefined = 'case $2 in NOPE) echo "hopper-secret: the hopper refused (403): job j1 has no vault grant" >&2; exit 1;; *) printf "value-of-%s" "$2";; esac') {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-env-'));
  dirs.push(dir);
  const c = jobMcpConfig({ mcpRegistry: false, toolPinning: false }, { servers: { graph: { type: 'stdio', command: process.execPath, args: ['-e', SERVER, 'one two'], env, attach: true } }, all: ['graph'], orgs: {}, repos: {}, machines: {} }, {}, undefined, true);
  mkdirSync(join(dir, 'hopper', 'mcp-attach'), { recursive: true });
  mkdirSync(join(dir, 'tmp'));
  writeFileSync(join(dir, MCP_ENV_CLIENT_FILE), MCP_ENV_CLIENT);
  writeFileSync(join(dir, MCP_ENV_FILE), c.files[MCP_ENV_FILE]!);
  if (helper) writeFileSync(join(dir, 'helper'), `#!/bin/sh\necho "$@" >> "${dir}/asked"\n${helper}\n`, { mode: 0o755 });
  const def = (JSON.parse(c.files[MCP_ATTACH_FILE]!) as { mcpServers: { graph: { command: string; args: string[] } } }).mcpServers.graph;
  const { HOPPER_SECRET: _none, ...rest } = process.env;
  const child = spawn(def.command, def.args, { env: { ...rest, TMPDIR: join(dir, 'tmp'), [MCP_ENV_CLIENT_VARIABLE]: join(dir, MCP_ENV_CLIENT_FILE), ...(helper ? { HOPPER_SECRET: join(dir, 'helper') } : {}) } });
  let stdout = '', stderr = '';
  const first = new Promise<string>((resolve) => child.stdout.on('data', (b: Buffer) => { stdout += b.toString(); if (stdout.includes('\n')) resolve(stdout); }));
  child.stderr.on('data', (b: Buffer) => { stderr += b.toString(); });
  const ended = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
  return { dir, child, first, ended, stderr: () => stderr, stdout: () => stdout };
}

describe('hopper-mcp-env', () => {
  it('gives the server its values, secrets and files, and takes the files away when it ends', async () => {
    const l = launch({ PLAIN: { value: 'a $HOME "b"' }, KEY: { secret: 'GRAPH_KEY' }, CREDENTIALS: { file: 'GRAPH_READER' } });
    const seen = JSON.parse(await l.first) as { file: string };
    expect(seen).toMatchObject({ plain: 'a $HOME "b"', key: 'value-of-GRAPH_KEY', text: 'value-of-GRAPH_READER', mode: '600', args: ['one two'] });
    expect(seen.file.startsWith(join(l.dir, 'tmp'))).toBe(true);
    l.child.stdin.end();
    expect(await l.ended).toBe(7);
    expect(existsSync(seen.file)).toBe(false);
    expect(readdirSync(join(l.dir, 'tmp'))).toEqual([]);
  });

  it('passes a stop on to the server, and takes the files away', async () => {
    const l = launch({ CREDENTIALS: { file: 'GRAPH_READER' } });
    await l.first;
    l.child.kill('SIGTERM');
    expect(await l.ended).not.toBe(0);
    expect(readdirSync(join(l.dir, 'tmp'))).toEqual([]);
  });

  it('starts no server when the vault refuses a secret, and says the vault\'s reason', async () => {
    const l = launch({ KEY: { secret: 'NOPE' } });
    expect(await l.ended).toBe(1);
    expect(l.stdout()).toBe('');
    expect(l.stderr()).toContain('server graph did not start');
    expect(l.stderr()).toContain('has no vault grant');
  });

  it('starts no server that needs a secret where there is no vault helper; one of plain values starts', async () => {
    const l = launch({ KEY: { secret: 'GRAPH_KEY' } }, '');
    expect(await l.ended).toBe(1);
    expect(l.stderr()).toContain('the vault gives a secret only to a job on a box');
    const plain = launch({ PLAIN: { value: 'x' } }, '');
    expect(JSON.parse(await plain.first)).toMatchObject({ plain: 'x' });
    plain.child.stdin.end();
    await plain.ended;
  });
});
