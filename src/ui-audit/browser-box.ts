// The browser server of an audit slice (issue #3232 part 6, design.md "UI audit loop"). Never on the hopper's host: a target
// names a browser server on Kubernetes (or another place) the hopper only reaches at its endpoint, or a box the hopper starts
// for the slice. The box is a need box of an approved template (the sandbox module's `needStep`, as a step schedule's run),
// its command the browser server, with TMPDIR at /tmp so Chromium's Unix socket paths stay short (#506). The server listens
// on 127.0.0.1 inside the box; the hopper holds a port on 127.0.0.1 of its own and joins each connection to it to the
// server through a command it starts in the box for that connection (the bastion's `relayCommand`, issue #2146). The box
// ends with the slice. No vault secret and no minted credential goes into it in this part.
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import type { BoxPipe } from '../domain/sandboxes.ts';
import { templateWait } from '../domain/sandboxes-before-start.ts';
import type { UiAuditTarget } from '../domain/ui-audit-settings.ts';
import type { TemplateView } from '../domain/vault.ts';
import { relayCommand } from '../sandbox/bastion.ts';
import { needEnv, type NeedBox, type NeedBoxIo, type NeedBoxResult, type RunningNeedBox } from '../sandbox/need-box.ts';
import { boxNeeds } from '../sandbox/need-steps.ts';
import type { BrowserServer } from './runner.ts';

/** How long a box's browser server may take to run: its image pulled and its box started. */
const START_MS = 10 * 60_000;
/** How long the box may live past its slice's time budget: the server's start and the slice's end. */
const BOX_SLACK_MS = 15 * 60_000;
/** The tail of the box's output kept to say why it ended. */
const LOG_TAIL = 2000;

export const NO_BOX_HERE = 'this hopper starts no box beside itself (no container runtime, or it runs on Kubernetes): name a browser server on Kubernetes by its endpoint alone';

export interface BrowserServersOptions {
  /** The user's templates now, as the vault shows them. */
  templates(): TemplateView[];
  /** Runs a need box (the sandbox module's `needStep`); absent: this hopper starts no box. */
  run?: (box: Omit<NeedBox, 'userId' | 'instanceId' | 'network'>, io: NeedBoxIo, run: { jobId: string; step: string; template: string }) => Promise<NeedBoxResult>;
  /** Where each box's own directory goes on this machine (scratch). */
  dir: string;
  log(line: string): void;
  newId?: () => string;
}

/** The template a target's box is made of, or why it cannot run now. */
function boxTemplate(o: BrowserServersOptions, t: UiAuditTarget, name: string): TemplateView {
  const tv = o.templates().find((x) => x.name === name);
  if (!tv) throw new Error(`template ${name} is not there: add it in Vault, or name another in the target's server`);
  if (boxNeeds(tv, undefined).length > 0) throw new Error(`template ${name} holds an AWS role, cluster or namespace the vault mints: a browser box gets no minted credential`);
  const waits = templateWait(tv, `ui-audit:${t.name}`);
  if (waits) throw new Error(`template ${name} is not ready now: ${waits}`);
  return tv;
}

/** Starts the browser server of a target's slice; throws with the reason when it cannot. */
export function createBrowserServers(o: BrowserServersOptions): (t: UiAuditTarget, signal: AbortSignal) => Promise<BrowserServer> {
  const newId = o.newId ?? (() => randomUUID());
  return async (t, signal) => {
    const s = t.server;
    if (!s) throw new Error(`UI audit target ${t.name} names no browser server`);
    if (!s.template || !s.command) return { endpoint: s.endpoint, stop: async () => undefined };
    if (!o.run) throw new Error(NO_BOX_HERE);
    const tv = boxTemplate(o, t, s.template);
    const id = newId(), box = `ui-audit-${t.name}-${id.slice(0, 8)}`, dir = join(o.dir, id);
    const inBox = new URL(s.endpoint), port = Number(inBox.port);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const halt = new AbortController();
    const onStop = (): void => halt.abort();
    signal.addEventListener('abort', onStop, { once: true });
    let tail = '';
    let running: (r: RunningNeedBox) => void = () => undefined;
    const ran = new Promise<RunningNeedBox>((resolve) => { running = resolve; });
    const done = o.run({
      name: box,
      template: { image: tv.image, ...(tv.tools ? { tools: tv.tools } : {}), ...(tv.egress?.length ? { egress: tv.egress } : {}), ...(tv.readOnly ? { readOnly: true } : {}), ...(tv.limits ? { limits: tv.limits } : {}) },
      env: needEnv({ command: `export TMPDIR=/tmp; ${s.command}`, outputs: [], credentials: [] }),
      timeoutMs: t.budget.seconds * 1000 + BOX_SLACK_MS, dir,
    }, { log: (chunk) => { tail = (tail + chunk).slice(-LOG_TAIL); }, signal: halt.signal, running }, { jobId: `ui-audit:${t.name}`, step: id, template: tv.name })
      .catch((e: unknown): NeedBoxResult => ({ exit: 125, problem: e instanceof Error ? e.message : String(e) }))
      .finally(() => rmSync(dir, { recursive: true, force: true }));
    const ending = async (): Promise<void> => { halt.abort(); signal.removeEventListener('abort', onStop); await done; };

    let startTimer: NodeJS.Timeout | undefined;
    const first = await Promise.race([
      ran.then((r) => ({ r })),
      done.then((end) => ({ end })),
      new Promise<{ late: true }>((resolve) => { startTimer = setTimeout(() => resolve({ late: true }), START_MS); startTimer.unref(); }),
    ]).finally(() => clearTimeout(startTimer));
    if (!('r' in first)) {
      await ending();
      const why = 'late' in first ? `it did not start in ${START_MS / 60_000} minutes`
        : `it ended with exit ${first.end.exit}${first.end.problem ? `: ${first.end.problem}` : ''}`;
      throw new Error(`the browser box ${box} of template ${tv.name}: ${why}${tail.trim() ? `; its output ends: ${tail.trim().slice(-500)}` : ''}`);
    }
    const pipe = first.r.pipe;
    if (!pipe) { await ending(); throw new Error(`the container runtime of the browser box ${box} starts no command in it: no driver reaches its server`); }

    // A port on 127.0.0.1 here; each connection joined to the server in the box.
    const open = new Set<Socket | BoxPipe>();
    const listener = createServer((sock) => {
      open.add(sock);
      sock.once('close', () => open.delete(sock));
      sock.on('error', () => undefined);
      sock.pause();
      pipe(relayCommand(port)).then((p) => {
        open.add(p);
        p.once('close', () => { open.delete(p); sock.destroy(); });
        p.on('error', () => sock.destroy());
        sock.once('close', () => p.destroy());
        sock.pipe(p); p.pipe(sock);
        sock.resume();
      }, (e: unknown) => {
        o.log(`hopper: UI audit target ${t.name}: a connection to its browser box ${box} did not open: ${e instanceof Error ? e.message : String(e)}`);
        sock.destroy();
      });
    });
    await new Promise<void>((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', () => resolve()); });
    const local = (listener.address() as { port: number }).port;
    const endpoint = new URL(s.endpoint);
    endpoint.hostname = '127.0.0.1';
    endpoint.port = String(local);
    let stopped: Promise<void> | undefined;
    return {
      endpoint: endpoint.toString(),
      stop: () => (stopped ??= (async () => {
        await new Promise<void>((resolve) => { listener.close(() => resolve()); for (const c of open) c.destroy(); });
        await ending();
      })()),
    };
  };
}
