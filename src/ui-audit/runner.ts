// The runner of the UI audit loop (issue #3232 part 6, design.md "UI audit loop"): one user's audit slices on the hopper's own
// scheduler, with no host cron and no long-lived browser on the hopper's host. At each tick it reads the settings fresh (#356),
// and for each target that is due (`runDue`) it claims the run in the database first — one per target and start, so two
// hoppers on one user's schema never run the same slice —, then starts the target's browser server (a box beside the
// hopper, or one on Kubernetes it only reaches: `startServer`), opens one session on it through a browser driver plugin
// (`connect`, the plugin host's `browserDriver`), lets the explorer walk the frontier (`exploreSlice`), closes the session,
// stops the server, and keeps the slice (`record`: `recordSlice`). The run's end says why it ended. The loop never stops
// because a slice found nothing new: the next slice runs after the target's cadence. Part 9: a target with a login has it
// read from the vault first (`login`, under a person's login grant), before any server starts, and the session logs in
// (`logIn`) before the explorer walks.
import type { BrowserDriver, UiAuditRun, UiGraphRepository } from '../domain/ui-audit-graph.ts';
import { uiAuditDue, type UiAuditSettings, type UiAuditTarget, type UiDriverId } from '../domain/ui-audit-settings.ts';
import type { UiVisit } from '../domain/ui-audit-slice.ts';
import { parseLogin, type UiLogin } from '../domain/ui-audit-login.ts';
import { exploreSlice } from './explorer.ts';
import { logIn } from './login.ts';
import type { SliceCounts } from './slices.ts';

/** How often the runner looks for due targets. */
export const UI_AUDIT_TICK_MS = 60_000;
/** How long past its time budget a run with no end is taken for one a stopped hopper left. */
const LEFT_GRACE_MS = 10 * 60_000;
/** How many times a session is asked of a server that is still starting, and the wait between two asks. */
const CONNECT_TRIES = 15;
const CONNECT_WAIT_MS = 2_000;

/** A target's browser server while its slice runs: where a driver reaches it, and how it is stopped. */
export interface BrowserServer { endpoint: string; stop(): Promise<void> }

export interface UiAuditRunnerOptions {
  /** This hopper, as a run's holder. */
  holder: string;
  settings(): UiAuditSettings;
  /** The harmless actions the behavior taxonomy names, read at each slice (issue #3294 part 3); absent: all of them. */
  harmless?(): readonly string[];
  graph: Pick<UiGraphRepository, 'states' | 'run' | 'claimRun' | 'endRun'>;
  /** Starts the target's browser server; throws with the reason when it cannot. */
  startServer(t: UiAuditTarget, signal: AbortSignal): Promise<BrowserServer>;
  /** A session through a browser driver plugin of kind `browser`; undefined: no such plugin is configured. */
  connect(browser: UiDriverId, endpoint: string, signal?: AbortSignal): Promise<BrowserDriver | undefined>;
  /** Keeps the slice: the deploy check, the visits folded, the findings kept as Signals. */
  record(t: UiAuditTarget, visits: readonly UiVisit[]): Promise<SliceCounts>;
  /** A target's login from the vault, under a person's login grant (part 9); absent: this hopper reads no login. */
  login?(t: UiAuditTarget): Promise<{ value: string } | { refused: string }>;
  log(line: string): void;
  now?: () => Date;
  tickMs?: number;
  connectTries?: number;
  connectWaitMs?: number;
}

export interface UiAuditRunner {
  start(): void;
  /** Runs each due target's slice; resolves when the slices it started end. */
  tick(): Promise<void>;
  /** Stops the ticks and each slice that runs, and waits for their servers to stop. */
  stop(): Promise<void>;
}

/** Whether the target's next slice is due: the loop and it on, its cadence passed, and no run of it going (one a stopped hopper left is taken again). */
export function runDue(s: UiAuditSettings, t: UiAuditTarget, last: UiAuditRun | undefined, now: Date): boolean {
  if (!last) return uiAuditDue(s, t, undefined, now);
  if (last.endedAt === undefined && now.getTime() - Date.parse(last.startedAt) < t.budget.seconds * 1000 + LEFT_GRACE_MS) return false;
  return uiAuditDue(s, t, last.startedAt, now);
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const pause = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve) => {
  if (ms <= 0 || signal.aborted) { resolve(); return; }
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

export function createUiAuditRunner(o: UiAuditRunnerOptions): UiAuditRunner {
  const now = o.now ?? (() => new Date());
  const stop = new AbortController();
  const going = new Map<string, Promise<void>>();
  /** The targets with no browser server already said, so the log says it once. */
  const said = new Set<string>();
  let timer: ReturnType<typeof setInterval> | undefined;

  /** A session on the server, asked again while it is still starting. */
  const session = async (t: UiAuditTarget, endpoint: string): Promise<BrowserDriver> => {
    const tries = o.connectTries ?? CONNECT_TRIES;
    for (let i = 1; ; i++) {
      try {
        const d = await o.connect(t.driver, endpoint, stop.signal);
        if (!d) throw Object.assign(new Error(`no ${t.driver} browser driver plugin is set: add one to the plugins config (browserDrivers)`), { final: true });
        return d;
      } catch (e) {
        if ((e as { final?: boolean }).final || i >= tries || stop.signal.aborted) throw e;
        await pause(o.connectWaitMs ?? CONNECT_WAIT_MS, stop.signal);
      }
    }
  };

  /** The target's login, read for this slice only; undefined for a target with none. Throws with a reason that never holds it. */
  const loginOf = async (t: UiAuditTarget): Promise<UiLogin | undefined> => {
    if (!t.login) return undefined;
    const why = (reason: string): Error => new Error(`its login ${t.login!.vaultItem}: ${reason}`);
    if (!o.login) throw why('this hopper reads no login from the vault');
    const r = await o.login(t);
    if ('refused' in r) throw why(r.refused);
    const l = parseLogin(r.value);
    if ('error' in l) throw why(l.error);
    return l;
  };

  const slice = async (t: UiAuditTarget, startedAt: string): Promise<void> => {
    let server: BrowserServer | undefined, driver: BrowserDriver | undefined;
    const end = (e: Omit<UiAuditRun, 'target' | 'holder' | 'startedAt' | 'endedAt'>): void => o.graph.endRun(t.name, startedAt, { endedAt: now().toISOString(), ...e });
    try {
      const login = await loginOf(t);
      server = await o.startServer(t, stop.signal);
      driver = await session(t, server.endpoint);
      if (login && t.login) await logIn(driver, t, login).catch((e: unknown) => { throw new Error(`its login ${t.login!.vaultItem}: ${message(e)}`); });
      const x = await exploreSlice({ target: t, states: o.graph.states(t.name), driver, now, ...(o.harmless ? { harmless: o.harmless() } : {}) });
      await driver.close().catch((e: unknown) => o.log(`hopper: UI audit target ${t.name}: its browser session did not close: ${message(e)}`));
      driver = undefined;
      if (stop.signal.aborted) { end({ stopped: 'stopped', visits: 0 }); return; }
      if (x.problems.length > 0) o.log(`hopper: UI audit target ${t.name}: ${x.problems.length} state(s) not visited: ${x.problems.slice(0, 5).join('; ')}`);
      if (x.visits.length > 0) await o.record(t, x.visits);
      end({ stopped: x.stopped, visits: x.visits.length });
    } catch (e) {
      if (stop.signal.aborted) { end({ stopped: 'stopped', visits: 0 }); return; }
      o.log(`hopper: UI audit target ${t.name}: its audit slice did not run: ${message(e)}`);
      end({ stopped: 'failed', visits: 0, problem: message(e).slice(0, 500) });
    } finally {
      await driver?.close().catch(() => undefined);
      await server?.stop().catch((e: unknown) => o.log(`hopper: UI audit target ${t.name}: its browser server did not stop: ${message(e)}`));
    }
  };

  const tick = async (): Promise<void> => {
    if (stop.signal.aborted) return;
    const s = o.settings(), at = now();
    for (const t of s.targets) {
      if (going.has(t.name)) continue;
      const last = o.graph.run(t.name);
      if (!runDue(s, t, last, at)) continue;
      if (!t.server) {
        if (!said.has(t.name)) { said.add(t.name); o.log(`hopper: UI audit target ${t.name} names no browser server: no audit slice of it runs (Settings → UI audit, server)`); }
        continue;
      }
      said.delete(t.name);
      const startedAt = at.toISOString();
      if (!o.graph.claimRun({ target: t.name, holder: o.holder, startedAt }, last?.startedAt)) continue;
      going.set(t.name, slice(t, startedAt).finally(() => going.delete(t.name)));
    }
    await Promise.all(going.values());
  };

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => { void tick().catch((e: unknown) => o.log(`hopper: the UI audit runner: ${message(e)}`)); }, o.tickMs ?? UI_AUDIT_TICK_MS);
      timer.unref();
    },
    tick,
    async stop() {
      if (timer) clearInterval(timer);
      stop.abort();
      await Promise.all(going.values());
    },
  };
}
