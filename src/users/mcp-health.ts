// The checks of the MCP registry's servers (issue #3456 part 3, design.md "Shared tools attached to jobs"): each on its own
// interval, and when a person asks. A remote server is contacted from here, with its header secrets, as at the relay; a stdio
// server is started on each machine its jobs run on (src/executors/mcp-probe.ts). Each lists its tools. What a check found is
// kept in memory, for the definition it was made with: after a restart, or a change of the server, it is checked again
// within a minute. A server that begins to fail, and one that works again, is an event each.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  checkTargets, mcpHealthSettingsOf, probeSpecOf, verdictOf, type McpCheck, type McpCheckTarget, type McpHealthSettings, type McpHealthView, type McpProbeFound, type McpProbeSpec,
} from '../domain/mcp-health.ts';
import type { McpFailing, McpRegistrySettings, McpServer } from '../domain/mcp-registry.ts';
import type { Clock } from '../domain/ports.ts';
import type { MachineSnapshot, NewEvent } from '../domain/types.ts';
import type { McpSecrets } from './mcp-secrets.ts';

const REMOTE_MS = 20_000;
/** How often the schedule looks for a check that is due. */
const TICK_MS = 60_000;

export interface McpHealth {
  view(): McpHealthView;
  /** Checks `server`, or every server, now; resolves with what is known then. */
  check(server?: string): Promise<McpHealthView>;
  /** What a job that starts on `machine` is told of the attached servers that fail. */
  failing(machine: string): McpFailing;
  failingAttached(): McpCheck[];
  /** Checks what is due: the schedule's tick. */
  tick(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

export interface McpHealthOptions {
  store: { events: { append(e: NewEvent): unknown }; settings: { getMcpRegistry(): McpRegistrySettings; getMcpHealth(): Partial<McpHealthSettings> | undefined } };
  secrets: Pick<McpSecrets, 'headers'>;
  machines(): Promise<readonly MachineSnapshot[]>;
  probe(m: MachineSnapshot, spec: McpProbeSpec, signal: AbortSignal): Promise<McpProbeFound>;
  clock: Clock;
  log(line: string): void;
  timeoutMs?: number;
}

type Kept = McpCheck & { def: string };
type Found = Pick<McpCheck, 'state' | 'why' | 'tools'>;

const defOf = (s: McpServer): string => JSON.stringify(s);
const keyOf = (server: string, machine?: string): string => `${server}\n${machine ?? ''}`;

/** What went wrong with a call, in one line: fetch says "fetch failed", and its cause says why. */
function reasonOf(e: unknown): string {
  const err = e as Error & { cause?: { message?: string; code?: string } };
  const cause = err.cause?.message || err.cause?.code;
  return `${err.message}${cause ? ` (${cause})` : ''}`.slice(0, 300);
}

export function createMcpHealth(o: McpHealthOptions): McpHealth {
  const kept = new Map<string, Kept>(), running = new Map<string, Promise<void>>(), stopped = new AbortController();
  const timeout = o.timeoutMs ?? REMOTE_MS;
  let timer: ReturnType<typeof setInterval> | undefined;
  const settings = (): McpHealthSettings => mcpHealthSettingsOf(o.store.settings.getMcpHealth());

  async function remote(registry: McpRegistrySettings, name: string, def: Exclude<McpServer, { type: 'stdio' }>): Promise<Found> {
    const secrets = o.secrets.headers(registry, name);
    if ('missing' in secrets) return { state: 'failing', why: `the secret of header ${secrets.missing}: ${secrets.why}` };
    const given = { requestInit: { headers: secrets.headers }, fetch: (url: string | URL, init?: RequestInit) => fetch(url, { ...init, redirect: 'manual' as const }) };
    const client = new Client({ name: 'hopper', version: '1.0.0' });
    try {
      // The SDK's timeout covers a request, not an event stream that never opens.
      const late = AbortSignal.any([stopped.signal, AbortSignal.timeout(timeout)]);
      const work = (async () => {
        await client.connect(def.type === 'http' ? new StreamableHTTPClientTransport(new URL(def.url), given) : new SSEClientTransport(new URL(def.url), given), { timeout });
        return (await client.listTools(undefined, { timeout })).tools.map((t) => t.name.slice(0, 128)).slice(0, 500);
      })();
      const tools = await Promise.race([work, new Promise<never>((_, reject) => { late.addEventListener('abort', () => reject(new Error(`it did not list its tools within ${timeout / 1000} s`)), { once: true }); })]);
      return { state: 'reachable', tools };
    } catch (e) {
      return { state: 'failing', why: reasonOf(e) };
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  async function look(t: McpCheckTarget, registry: McpRegistrySettings, def: McpServer): Promise<Found> {
    if (def.type !== 'stdio') return remote(registry, t.server, def);
    return verdictOf(def, t.machine!.id, await o.probe(t.machine!, probeSpecOf(def), stopped.signal));
  }

  async function once(t: McpCheckTarget): Promise<void> {
    const registry = o.store.settings.getMcpRegistry(), def = registry.servers[t.server];
    if (!def) return;
    let found = await look(t, registry, def);
    // A busy machine or a short outage fails one try: a server is failing when it fails twice.
    if (found.state === 'failing' && !stopped.signal.aborted) found = await look(t, registry, def);
    if (stopped.signal.aborted) return;
    const key = keyOf(t.server, t.machine?.id), at = o.clock.now().toISOString(), before = kept.get(key), was = before?.def === defOf(def) ? before : undefined;
    kept.set(key, { server: t.server, ...(t.machine ? { machine: t.machine.id } : {}), ...found, at, since: was?.state === found.state ? was.since : at, def: defOf(def) });
    const where = { server: t.server, ...(t.machine ? { machine: t.machine.id } : {}) };
    if (found.state === 'failing' && was?.state !== 'failing') o.store.events.append({ type: 'mcp_server.failing', data: { ...where, why: found.why ?? '' } });
    if (found.state === 'reachable' && before?.state === 'failing') o.store.events.append({ type: 'mcp_server.recovered', data: where });
  }

  /** One check of a target at a time; a second ask gets the one that runs. */
  function run(t: McpCheckTarget): Promise<void> {
    const key = keyOf(t.server, t.machine?.id), now = running.get(key);
    if (now) return now;
    const p = once(t).catch((e: unknown) => { o.log(`hopper: the check of MCP server ${t.server}: ${(e as Error).message}`); }).finally(() => running.delete(key));
    running.set(key, p);
    return p;
  }

  /** Remote servers all at once; the stdio servers of one machine one after the other. */
  async function runAll(targets: readonly McpCheckTarget[]): Promise<void> {
    const machines = new Map<string, McpCheckTarget[]>();
    for (const t of targets) if (t.machine) machines.set(t.machine.id, [...(machines.get(t.machine.id) ?? []), t]);
    await Promise.all([
      ...targets.filter((t) => !t.machine).map(run),
      ...[...machines.values()].map(async (list) => { for (const t of list) if (!stopped.signal.aborted) await run(t); }),
    ]);
  }

  /** The checks that still stand: of a server as it is defined now. */
  const standing = (registry: McpRegistrySettings): Kept[] => [...kept.values()].filter((k) => Object.hasOwn(registry.servers, k.server) && defOf(registry.servers[k.server]!) === k.def);
  const failingNow = (): Kept[] => { const r = o.store.settings.getMcpRegistry(); return standing(r).filter((k) => k.state === 'failing' && r.servers[k.server]!.attach); };
  const shown = ({ def: _def, ...c }: Kept): McpCheck => c;
  const view = (): McpHealthView => ({
    settings: settings(),
    checks: standing(o.store.settings.getMcpRegistry()).map(shown).sort((a, b) => a.server.localeCompare(b.server) || (a.machine ?? '').localeCompare(b.machine ?? '')),
  });

  async function tick(): Promise<void> {
    const { everyMinutes } = settings(), registry = o.store.settings.getMcpRegistry(), names = Object.keys(registry.servers);
    if (names.length === 0) { kept.clear(); return; }
    const machines = await o.machines();
    // A machine that is offline or gone runs no job: what its last check found is dropped, and it is checked when it is back.
    for (const [key, k] of kept) if (!Object.hasOwn(registry.servers, k.server) || (k.machine !== undefined && !machines.some((m) => m.id === k.machine && m.online))) kept.delete(key);
    if (everyMinutes === 0) return;
    const before = o.clock.now().getTime() - everyMinutes * 60_000;
    await runAll(checkTargets(registry, machines, names, true).filter((t) => {
      const k = kept.get(keyOf(t.server, t.machine?.id));
      return !k || k.def !== defOf(registry.servers[t.server]!) || Date.parse(k.at) <= before;
    }));
  }

  return {
    view, tick,
    async check(server) {
      const registry = o.store.settings.getMcpRegistry();
      await runAll(checkTargets(registry, await o.machines(), server === undefined ? Object.keys(registry.servers) : [server], false));
      return view();
    },
    failing(machine) {
      const servers = Object.fromEntries(failingNow().filter((k) => k.machine === undefined || k.machine === machine).map((k) => [k.server, k.why ?? 'no reason']));
      return { servers, failJob: settings().onFailing === 'fail-job' };
    },
    failingAttached: () => failingNow().map(shown),
    start() {
      if (timer) return;
      const go = () => { tick().catch((e: unknown) => o.log(`hopper: the MCP server checks: ${(e as Error).message}`)); };
      timer = setInterval(go, TICK_MS);
      timer.unref();
      go();
    },
    async stop() {
      clearInterval(timer);
      stopped.abort();
      await Promise.all(running.values());
    },
  };
}
