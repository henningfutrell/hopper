// Issue #3456 part 2, through the real daemon, a real joined box and the client's own vault helper: a stdio server of the
// registry takes a vault secret as a variable and one as a file. The job's agent config, the API and the events never hold a
// value; the server gets them after the job's vault grant, and the vault records each read.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MCP_ENV_CLIENT_FILE, MCP_ENV_FILE } from '../../src/domain/mcp-env.ts';
import { MCP_ATTACH_FILE, jobMcpConfig, type McpRegistrySettings } from '../../src/domain/mcp-registry.ts';
import { MCP_ENV_CLIENT } from '../../src/github-proxy/mcp-env-script.ts';
import { HELPER_FILE } from '../../src/client/vault.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { restoreEnv } from '../support/env.ts';
import { boxes, grantVault } from '../support/vault-box.ts';
import { KEY } from '../support/webhooks.ts';

const VALUE = 'graph-key-0123456789-never-shown', FILE = '{"type":"service_account","private_key":"never-shown-either"}';
const box = boxes();
const saved = { ...process.env };
const cleanups: (() => void)[] = [];
let t: TestApp | undefined;
afterEach(async () => {
  await box.end();
  await t?.stop();
  t = undefined;
  for (const c of cleanups.splice(0)) c();
  restoreEnv(saved);
});

const SERVER = 'console.log(JSON.stringify({ key: process.env.GRAPH_KEY, text: require("node:fs").readFileSync(process.env.GRAPH_FILE, "utf8") }))';

describe('a stdio server\'s environment from the vault', () => {
  it('reaches the server process after the grant, and shows nowhere else', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    process.env.FAKE_HERDR_DIR = join(db.dbPath, '..');
    process.env.FAKE_HERDR_RUNNING = '1';
    const a = t = await startTestApp({ dbPath: db.dbPath, secrets: { HOPPER_MASTER_KEY: KEY }, plugins: { executors: [{ name: 'test', plugin: 'test' }], machines: [], machineDefaults: { lanes: 1, executors: ['scripted'] } } });
    const token = await a.login();
    const vault = (body: Record<string, unknown>) => a.ui('/ui/api/vault', body, { token });
    await vault({ action: 'set', name: 'GRAPH_KEY', value: VALUE });
    await vault({ action: 'set', name: 'GRAPH_READER', value: FILE });
    await vault({ action: 'save-template', name: 'graph', image: 'localhost/box:1', secrets: ['GRAPH_KEY', 'GRAPH_READER'] });
    await vault({ action: 'approve-template', name: 'graph' });
    const servers = { graph: { type: 'stdio', command: process.execPath, args: ['-e', SERVER], env: { GRAPH_KEY: { secret: 'GRAPH_KEY' }, GRAPH_FILE: { file: 'GRAPH_READER' } }, attach: true } };
    const post = (s: unknown) => a.ui<{ registry: McpRegistrySettings; error?: string; presets: { id: string }[] }>('/ui/api/mcp-registry', { servers: s, all: ['graph'], orgs: {}, repos: {}, machines: {} }, { token });
    const refused = await post({ graph: { ...servers.graph, env: { HOPPER_URL: { value: 'x' } } } });
    expect(refused.status).toBe(400);
    expect((await post({ graph: { ...servers.graph, env: { KEY: { value: '' } } } })).status).toBe(400);
    const kept = await post(servers);
    expect(kept.status).toBe(200);
    expect(kept.body.registry.servers).toEqual(servers);
    expect(kept.body.presets.map((p) => p.id)).toContain('spannercg-cloud');
    // Read back from the database, not the answer.
    const registry = a.user().store.settings.getMcpRegistry();
    expect(registry.servers).toEqual(servers);

    const client = await box.join(a, token, 'graph-box', 'graph');
    const job = await a.pull({ op: 'sleep', ms: 60000 });
    await a.waitForStatus(job.id, 'running', 10000);
    const dir = mkdtempSync(join(tmpdir(), 'mcp-env-job-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const config = jobMcpConfig({ mcpRegistry: false, toolPinning: false }, registry, {}, undefined, true);
    mkdirSync(join(dir, 'hopper'));
    writeFileSync(join(dir, MCP_ENV_FILE), config.files[MCP_ENV_FILE]!);
    writeFileSync(join(dir, MCP_ENV_CLIENT_FILE), MCP_ENV_CLIENT);
    const def = (JSON.parse(config.files[MCP_ATTACH_FILE]!) as { mcpServers: { graph: { command: string; args: string[] } } }).mcpServers.graph;
    const env = { PATH: process.env.PATH, TMPDIR: dir, HOPPER_MCP_ENV: join(dir, MCP_ENV_CLIENT_FILE), HOPPER_SECRET: join(client, HELPER_FILE), HOPPER_TOKEN_FILE: box.tokenFileOf(a, job.id) };
    const serve = () => new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const child = spawn(def.command, def.args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', err = '';
      child.stdout.on('data', (b: Buffer) => { out += b.toString(); });
      child.stderr.on('data', (b: Buffer) => { err += b.toString(); });
      child.on('close', (code) => resolve({ code, out, err }));
    });

    const before = await serve();
    expect(before).toMatchObject({ code: 1, out: '' });
    expect(before.err).toContain('has no vault grant');
    await grantVault(a, job.id);
    expect(JSON.parse((await serve()).out)).toEqual({ key: VALUE, text: FILE });

    const events = JSON.stringify(await a.events());
    const view = JSON.stringify((await a.api('GET', '/api/mcp-registry')).body);
    for (const text of [events, view, JSON.stringify(config)]) {
      expect(text).not.toContain(VALUE);
      expect(text).not.toContain('never-shown-either');
    }
    expect((await a.events()).filter((e) => e.type === 'vault.delivered').length).toBeGreaterThanOrEqual(2);
  }, 40_000);
});
