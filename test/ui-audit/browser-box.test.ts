// The browser server of an audit slice (issue #3232 part 6, design.md "UI audit loop"): a target's browser runs in a box the
// hopper starts beside itself — a need box of an approved template, its command the browser server, TMPDIR short for
// Chromium's sockets (#506) — or on Kubernetes, at an endpoint the hopper only reaches. Never on the hopper's host. The
// box's server listens on 127.0.0.1 inside it; the hopper joins each connection of the browser driver to it through a command
// it starts in the box (the bastion's relay command), at a port on 127.0.0.1 of its own.
//
// Feature: the browser server of an audit slice
//   Scenario: a server on Kubernetes is reached at its endpoint; no box starts
//   Scenario: a box server runs its command in a need box of its template, and is reached through a pipe into the box
//   Scenario: no runtime, a missing or unready template, or a box that ends first: no server, and the reason
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BoxPipe } from '../../src/domain/sandboxes.ts';
import { parseUiAuditSettings, type UiAuditTarget } from '../../src/domain/ui-audit-settings.ts';
import type { TemplateView } from '../../src/domain/vault.ts';
import type { NeedBox, NeedBoxIo, NeedBoxResult } from '../../src/sandbox/need-box.ts';
import { createBrowserServers, type BrowserServersOptions } from '../../src/ui-audit/browser-box.ts';

const READY = {
  name: 'browser', image: 'ghcr.io/example/box:browser', profiles: [], egress: ['app.example.test:443'], secrets: [], gives: [],
  approval: { by: 'a person' }, pending: { secrets: [], image: false, egress: [], profiles: [] },
} as unknown as TemplateView;

function target(server: Record<string, unknown>): UiAuditTarget {
  const r = parseUiAuditSettings({ targets: [{ name: 'app', baseUrl: 'https://app.example.test', server }] });
  if ('error' in r) throw new Error(r.error);
  return r.settings.targets[0]!;
}
const BOX = { template: 'browser', command: 'node /srv/browser-service.js', endpoint: 'http://127.0.0.1:9323/' };

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r)))); });

/** The browser service "in the box": a plain HTTP server on loopback here. */
async function inBoxService(): Promise<number> {
  const s = createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ path: req.url })); });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return (s.address() as AddressInfo).port;
}

/** A need box that runs until it is stopped, and pipes each command to the in-box service at `port`. */
function fakeRun(port: number, seen: { box?: Omit<NeedBox, 'userId' | 'instanceId' | 'network'>; cmds: string[][]; run?: unknown }) {
  return async (box: Omit<NeedBox, 'userId' | 'instanceId' | 'network'>, io: NeedBoxIo, run: unknown): Promise<NeedBoxResult> => {
    seen.box = box; seen.run = run;
    io.log('browser service listening\n');
    io.running?.({
      renew: async () => undefined,
      pipe: async (cmd) => { seen.cmds.push([...cmd]); return Object.assign(connect(port, '127.0.0.1'), { stderr: () => '' }) as unknown as BoxPipe; },
    });
    await new Promise<void>((r) => io.signal.addEventListener('abort', () => r()));
    return { exit: 137, stopped: 'cancelled' };
  };
}

function options(over: Partial<BrowserServersOptions> = {}): BrowserServersOptions {
  return { templates: () => [READY], dir: mkdtempSync(join(process.env.TMPDIR ?? '.', 'ui-box-')), log: () => undefined, ...over };
}

describe('the browser server of an audit slice', () => {
  it('reaches a server on Kubernetes at its endpoint, and starts no box', async () => {
    let ran = false;
    const start = createBrowserServers(options({ run: async () => { ran = true; return { exit: 0 }; } }));
    const s = await start(target({ endpoint: 'ws://browser.audit.svc:3000/' }), new AbortController().signal);
    expect(s.endpoint).toBe('ws://browser.audit.svc:3000/');
    await s.stop();
    expect(ran).toBe(false);
  });

  it('runs the server in a need box of its template, and joins each connection to it through a pipe into the box', async () => {
    const port = await inBoxService(), seen: { box?: Omit<NeedBox, 'userId' | 'instanceId' | 'network'>; cmds: string[][]; run?: unknown } = { cmds: [] };
    const start = createBrowserServers(options({ run: fakeRun(port, seen) }));
    const s = await start(target(BOX), new AbortController().signal);
    expect(s.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(s.endpoint).not.toBe('http://127.0.0.1:9323/');
    expect(seen.box?.template).toEqual({ image: READY.image, egress: ['app.example.test:443'] });
    expect(seen.box?.env.HOPPER_STEP_COMMAND).toBe('export TMPDIR=/tmp; node /srv/browser-service.js');
    expect(seen.box?.files).toBeUndefined();
    expect(seen.run).toMatchObject({ jobId: 'ui-audit:app', template: 'browser' });

    const answer = await (await fetch(`${s.endpoint}sessions`, { method: 'POST' })).json();
    expect(answer).toEqual({ path: '/sessions' });
    // The command joins the connection to the server's port inside the box.
    expect(seen.cmds[0]).toEqual(['sh', '-c', expect.stringContaining('127.0.0.1'), 'hopper-relay', '9323']);
    await s.stop();
    await expect(fetch(`${s.endpoint}sessions`)).rejects.toThrow();
  });

  it('says why no server starts: no runtime, a missing or unready template, a box that ends first', async () => {
    const signal = new AbortController().signal;
    await expect(createBrowserServers(options())(target(BOX), signal)).rejects.toThrow(/starts no box/);
    const run = async (): Promise<NeedBoxResult> => ({ exit: 0 });
    await expect(createBrowserServers(options({ run, templates: () => [] }))(target(BOX), signal)).rejects.toThrow(/template browser is not there/);
    await expect(createBrowserServers(options({ run, templates: () => [{ ...READY, approval: undefined } as unknown as TemplateView] }))(target(BOX), signal)).rejects.toThrow(/not ready/);
    const ended = async (_b: unknown, io: NeedBoxIo): Promise<NeedBoxResult> => { io.log('node: not found\n'); return { exit: 127 }; };
    await expect(createBrowserServers(options({ run: ended }))(target(BOX), signal)).rejects.toThrow(/ended with exit 127.*node: not found/s);
  });
});
