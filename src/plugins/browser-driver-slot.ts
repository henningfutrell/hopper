// The browser-driver role's slots (issue #3231 part 3, design.md "The browser-driver role"): 0..n browser driver plugin
// instances, following the plugins config live (issue #356), each named after its instance. None unless the plugins config
// names one. One that cannot run — unknown plugin, invalid options, unavailable, create throwing — is dropped with its reason;
// never a boot failure. The session the host hands out checks each answer (`uiObservationProblem`) and ends each call at
// `DRIVE_TIMEOUT_MS`, so one driver that hangs never holds its caller.
import { endpointProblem, uiObservationProblem, type BrowserDriverPlugin } from '../domain/plugin-browser-drivers.ts';
import type { BrowserDriver, UiObservation } from '../domain/ui-audit-graph.ts';
import { UI_DRIVERS, type UiDriverId } from '../domain/ui-audit-settings.ts';
import type { InstanceSpec } from '../domain/types.ts';
import type { SlotDeps } from './router-slot.ts';
import { buildOne, followSpecs, type Built } from './source-slots.ts';

/** How long one call of a driver — connect, open, act or close — may take. */
export const DRIVE_TIMEOUT_MS = 60_000;

/** A driver that says no browser kind the UI audit loop knows cannot run: a target could never pick it. */
const knownBrowser = (i: BrowserDriverPlugin): string | undefined =>
  ((UI_DRIVERS as readonly string[]).includes(i.browser) ? undefined : `its browser is ${String(i.browser)}, not one of ${UI_DRIVERS.join(', ')}`);

/** The browser drivers as the plugins config names them now; one no longer named is dropped. */
export function applyBrowserDriverSpecs(slot: { built?: Built<BrowserDriverPlugin>[] }, specs: InstanceSpec[], deps: SlotDeps): Promise<boolean> {
  return followSpecs(slot, specs, {
    label: 'browser driver', logger: deps.logger,
    build: async (spec) => {
      const b = await buildOne('browser-driver', spec, deps, { check: knownBrowser });
      return b.instance ? { ...b, instance: Object.create(b.instance, { name: { value: b.spec.name, enumerable: true } }) as BrowserDriverPlugin } : b;
    },
  });
}

async function timed<T>(name: string, work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`browser driver ${name} did not answer in ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    timer.unref();
  });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

/** `driver` as the caller gets it: each answer checked, each call timed, and nothing after close. */
function guarded(name: string, driver: BrowserDriver, timeoutMs: number): BrowserDriver {
  let closed = false;
  const observe = async (work: () => Promise<UiObservation>): Promise<UiObservation> => {
    if (closed) throw new Error('the browser driver session is closed');
    const o = await timed(name, work(), timeoutMs);
    const problem = uiObservationProblem(o);
    if (problem) throw new Error(`browser driver ${name} answered ${problem}`);
    return o;
  };
  const fill = driver.fillSecret?.bind(driver);
  return {
    open: (url) => observe(() => driver.open(url)),
    act: (action) => observe(() => driver.act(action)),
    // Part 9: a login's field, filled; an error of the driver is said without its text, which may hold the value.
    ...(fill ? { async fillSecret(selector: string, value: string) {
      if (closed) throw new Error('the browser driver session is closed');
      await timed(name, fill(selector, value).then(() => undefined), timeoutMs).catch((e: unknown) => {
        if (e instanceof Error && e.message.startsWith(`browser driver ${name} did not answer`)) throw e;
        throw new Error(`browser driver ${name} could not fill the login field ${selector}`);
      });
    } } : {}),
    async close() {
      if (closed) return;
      closed = true;
      await timed(name, driver.close(), timeoutMs);
    },
  };
}

/**
 * A new session on the browser server at `endpoint`, through the first browser driver of kind `browser` that runs; undefined
 * when no instance is configured. Throws when the endpoint is no browser server's address, when the instances that could be
 * it cannot run, or when the connect throws or takes longer than `timeoutMs`.
 */
export async function connectThrough(built: Built<BrowserDriverPlugin>[], browser: UiDriverId, endpoint: string, timeoutMs = DRIVE_TIMEOUT_MS): Promise<BrowserDriver | undefined> {
  const bad = endpointProblem(endpoint);
  if (bad) throw new Error(bad);
  const b = built.find((x) => x.instance?.browser === browser);
  if (!b?.instance) {
    const down = built.filter((x) => !x.instance);
    if (down.length === 0) return undefined;
    throw new Error(`no ${browser} browser driver can run: ${down.map((x) => `${x.spec.name}: ${x.reason}`).join('; ')}`);
  }
  return guarded(b.spec.name, await timed(b.spec.name, b.instance.connect(endpoint), timeoutMs), timeoutMs);
}
