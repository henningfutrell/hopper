// The herdr CLI client on a client target (issues #59, #308, design.md "Client targets"): every herdr call
// goes over HTTP/2 down the machine's link — the socket its client dialled in on — signed with the client
// token; an answer the client did not sign is not believed. The client is real; the hopper's end is a
// loopback server standing for the hopper's links. herdr is the stand-in.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createH2Server } from 'node:http2';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mintToken } from '../../src/client/signature.ts';
import { ClientError, clientClaude, clientScript, clientWorkTree } from '../../src/executors/client.ts';
import { startClient as startFieldClient } from '../fixtures/client-835e17bd3c9c6ac3/server.ts';
import { HerdrError, createHerdrCliClient } from '../../src/executors/herdr/index.ts';
import { startTestClient, type TestClient } from '../support/client.ts';
import { waitFor } from '../support/wait.ts';
import { restoreEnv } from '../support/env.ts';

const HERDR = fileURLToPath(new URL('../herdr/fake-herdr-bin.mjs', import.meta.url));
chmodSync(HERDR, 0o755);
const CLAUDE = fileURLToPath(new URL('../plugins/fake-claude-plan.mjs', import.meta.url));
const TOKEN = mintToken();

let dir: string;
let client: TestClient | undefined;
const saved = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'jh-ct-'));
  process.env.FAKE_HERDR_DIR = dir;
});
afterEach(async () => {
  await client?.stop();
  client = undefined;
  restoreEnv(saved);
  rmSync(dir, { recursive: true, force: true });
});

const hopper = (token = TOKEN) => createHerdrCliClient({ client: client!.transport(token) });
const serve = async (token = TOKEN) => { client = await startTestClient({ token: () => token, herdrBin: HERDR, session: 'hopper' }); };
const herdrCalls = (): string[][] => (existsSync(join(dir, 'calls.jsonl'))
  ? readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { argv: string[] }).argv) : []);

describe('herdr over a client target', () => {
  it('herdr calls run in the client\'s own herdr session, and results come back as they do locally', async () => {
    await serve();
    expect(await hopper().getAgent('jh-a')).toEqual({ status: 'idle', stateChangeSeq: 4, paneId: 'w7:p5', terminalId: 'term_a1' });
    expect(await hopper().getAgent('jh-gone')).toBeNull();
    await expect(hopper().run(['usage'])).rejects.toMatchObject({ code: 'usage' });
    const text = `it's "quoted" $HOME \`date\` ; | &\nsecond line`;
    await hopper().prompt('jh-a', text);
    expect(herdrCalls().at(-1)).toEqual(['--session', 'hopper', 'agent', 'prompt', 'jh-a', text]);
  });

  it('the client refuses a hopper with the wrong token: code client, herdr never runs', async () => {
    await serve();
    const err = await hopper(mintToken()).getAgent('jh-a').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HerdrError);
    expect(err).toMatchObject({ code: 'client', message: expect.stringMatching(/refused the hopper \(401\)/) });
    expect(herdrCalls()).toEqual([]);
  });

  it('the hopper cannot make the client run another session: --session in the args is refused', async () => {
    await serve();
    await expect(hopper().exec(['--session', 'default', 'status', 'server'])).rejects.toMatchObject({ code: 'client', message: expect.stringMatching(/400/) });
    expect(herdrCalls()).toEqual([]);
  });

  it('something else on the link that cannot sign as the client: not believed', async () => {
    const impostor = createH2Server((_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ code: 0, stdout: 'status: running\n', stderr: '' })); });
    let link: Socket | undefined;
    const end = createServer((s) => { link = s; impostor.emit('connection', s); });
    await new Promise<void>((r) => end.listen(0, '127.0.0.1', r));
    const dialled = connect((end.address() as { port: number }).port, '127.0.0.1');
    try {
      await waitFor(() => link, { what: 'the impostor\'s link' });
      // The hopper's end is the dialled socket's peer; here the impostor answers on it.
      const h = createHerdrCliClient({ client: { machine: 'studio', link: () => dialled, token: () => TOKEN } });
      await expect(h.exec(['status', 'server'])).rejects.toMatchObject({ code: 'client', message: expect.stringMatching(/did not prove itself/) });
    } finally {
      dialled.destroy();
      await new Promise((r) => end.close(r));
    }
  });

  it('a client on an older release, asked for a call it does not have: the error says so, not a signature failure (issue #545)', async () => {
    const install = join(dir, 'hopper-client');
    cpSync(fileURLToPath(new URL('../fixtures/client-835e17bd3c9c6ac3', import.meta.url)), install, { recursive: true });
    client = await startTestClient({ token: () => TOKEN, herdrBin: HERDR, session: 'hopper', installDir: install, start: startFieldClient });
    const err = await clientScript(client.transport(TOKEN), '/discover', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClientError);
    expect((err as Error).message).toBe('client studio runs an older client release, which has no /discover: the hopper loads its own release there once no job runs on it');
    expect((err as Error).message).not.toMatch(/prove itself/);
  });

  it('not dialled in: code client, not dialled in', async () => {
    const h = createHerdrCliClient({ client: { machine: 'studio', link: () => undefined, token: () => TOKEN } });
    await expect(h.exec(['status', 'server'])).rejects.toMatchObject({ code: 'client', message: expect.stringMatching(/is not dialled in/) });
  });

  it('a link that ends is dialled again; the next call goes down the new one', async () => {
    await serve();
    process.env.FAKE_HERDR_RUNNING = '1';
    await hopper().exec(['status', 'server']);
    const first = client!.link();
    first!.destroy();
    const out = await waitFor(async () => (client!.link() && client!.link() !== first ? hopper().exec(['status', 'server']).catch(() => undefined) : undefined), { timeoutMs: 5000, what: 'the new link' });
    expect(out).toMatch(/status: running/);
  });

  it('a usage read on a lane pod runs with the token it carries, as CLAUDE_CODE_OAUTH_TOKEN; anything but a setup token is refused (issue #1287)', async () => {
    const plan = mkdtempSync(join(tmpdir(), 'jh-ct-plan-'));
    process.env.FAKE_PLAN_DIR = plan;
    try {
      client = await startTestClient({ token: () => TOKEN, herdrBin: HERDR, claudeBin: CLAUDE, session: 'hopper' });
      const t = client.transport(TOKEN);
      await expect(clientClaude(t, ['auth', 'status', '--json'], 15000, 'sk-ant-ort01-refresh-0123456789')).rejects.toThrow(/400/);
      expect(existsSync(join(plan, 'calls.jsonl'))).toBe(false);
      expect(await clientClaude(t, ['auth', 'status', '--json'], 15000, 'sk-ant-oat01-lane-pod-0123456789')).toMatchObject({ code: 0 });
      expect(await clientClaude(t, ['auth', 'status', '--json'], 15000)).toMatchObject({ code: 0 });
      const ran = readFileSync(join(plan, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { token?: boolean });
      expect(ran.map((c) => c.token)).toEqual([true, undefined]);
    } finally {
      rmSync(plan, { recursive: true, force: true });
    }
  });

  it('the client runs only the two read-only claude calls of a usage read (issue #366): anything else is refused, claude never runs', async () => {
    const plan = mkdtempSync(join(tmpdir(), 'jh-ct-plan-'));
    process.env.FAKE_PLAN_DIR = plan;
    try {
      client = await startTestClient({ token: () => TOKEN, herdrBin: HERDR, claudeBin: CLAUDE, session: 'hopper' });
      const t = client.transport(TOKEN);
      await expect(clientClaude(t, ['-p', 'write a poem'], 15000)).rejects.toThrow(/400/);
      await expect(clientClaude(t, ['-p', '/usage', '--output-format', 'json'], 15000)).rejects.toThrow(/400/);
      expect(existsSync(join(plan, 'calls.jsonl'))).toBe(false);
      const auth = await clientClaude(t, ['auth', 'status', '--json'], 15000);
      expect(auth).toMatchObject({ code: 0 });
      expect(JSON.parse(auth.stdout)).toMatchObject({ loggedIn: true });
      const wrong = await clientClaude(client.transport(mintToken()), ['auth', 'status', '--json'], 15000).catch((e: unknown) => e);
      expect(wrong).toBeInstanceOf(ClientError);
      expect(readFileSync(join(plan, 'calls.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
    } finally {
      rmSync(plan, { recursive: true, force: true });
    }
  });

  it('a client token too short to be safe: refused before anything is sent', async () => {
    await serve();
    await expect(hopper('short').exec(['status', 'server'])).rejects.toMatchObject({ code: 'client', message: expect.stringMatching(/at least 43/) });
  });
});

// Issue #361: the hopper makes a client target's work tree through its client, when it probes it.
describe('a client target\'s work tree', () => {
  it('made where it names; one that cannot be made says why; the client\'s home itself is refused', async () => {
    await serve();
    const t = client!.transport(TOKEN);
    expect(await clientWorkTree(t, join(dir, 'trees', 'a'))).toEqual({});
    expect(existsSync(join(dir, 'trees', 'a'))).toBe(true);
    expect((await clientWorkTree(t, '/proc/hopper-no-such/tree')).workTreeProblem).toMatch(/^its work tree \/proc\/hopper-no-such\/tree cannot be made: /);
    expect(await clientWorkTree(t, '~')).toEqual({ workTreeProblem: 'its work tree ~ is its home or above it: a job runs only in a directory below the home' });
  });
});

