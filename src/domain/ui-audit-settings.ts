// The UI audit settings (issue #3232, design.md "UI audit loop"): the loop on or off, which browser drivers an admin turned on
// (Playwright always; Puppeteer and Selenium off until chosen), and each **UI audit target** — its name, base URL, cadence,
// audit slice budget, checks, driver, safe-action lists and the vault item of its login. No target, no run: the loop is
// off until a target is set. A setting holds no secret: a login is named by its vault item only. Part 6: where its browser
// runs, a box the hopper starts or a browser server on Kubernetes (`server`). Issue #3293: the advisor plugins it asks. Issue #3294 part 5: its checks are UI check plugin instances. Pure.
import { endpointProblem } from './plugin-browser-drivers.ts';
import { VAULT_SECRET_NAME } from './vault.ts';

export type UiDriverId = 'playwright' | 'puppeteer' | 'selenium';
export const UI_DRIVERS: readonly UiDriverId[] = ['playwright', 'puppeteer', 'selenium'];

/** The bundled UI checks (issue #3294 part 5): each a `ui-check` plugin of that name, the checks a target runs by default. */
export type UiAuditCheck = 'console-error' | 'failed-request' | 'broken-link' | 'dead-end' | 'accessibility' | 'layout'
  | 'slow-state' | 'never-enabled' | 'needs-role';
export const UI_AUDIT_CHECKS: readonly UiAuditCheck[] = ['console-error', 'failed-request', 'broken-link', 'dead-end',
  'accessibility', 'layout', 'slow-state', 'never-enabled', 'needs-role'];

export interface UiAuditTarget {
  name: string;
  /** Its origin and base path, no trailing slash, no user or password. */
  baseUrl: string;
  on: boolean;
  /** The time between two audit slices of it. */
  everyMinutes: number;
  /** One audit slice's bounds: seconds, states visited, and depth from the root. */
  budget: { seconds: number; steps: number; depth: number };
  /** The `ui-check` plugin instances each visit runs, by their names in the plugins config (issue #3294 part 5). Unset: the bundled checks. */
  checks: string[];
  driver: UiDriverId;
  allow: string[];
  deny: string[];
  allowOrigins: string[];
  /** A visit slower than this is a slow state. */
  slowMs: number;
  /**
   * The vault secret of the user's that holds its login, read for a slice only under a person's login grant (part 9,
   * `src/domain/ui-audit-login.ts`), and `route`, the path of its login page under `baseUrl` (absent: `/login`).
   */
  login?: { vaultItem: string; route?: string };
  /**
   * Where its deploy fingerprint comes from (part 5): a `monitor` plugin instance and the target it reads (#3175, #3231). A
   * new fingerprint is a deploy, which marks every UI state changed. Absent: no deploy is seen, only each page's fingerprint.
   */
  deploy?: { monitor: string; target: string };
  /**
   * Where its browser runs (part 6). `endpoint` alone: a browser server on Kubernetes (or another place that is not the
   * hopper's host) the hopper reaches there. With `template` and `command`: the hopper starts a need box of that approved
   * template that runs `command`, a browser server that listens at `endpoint` inside the box, on 127.0.0.1 with its port.
   * Absent: no audit slice of it runs.
   */
  server?: { endpoint: string; template?: string; command?: string };
  /**
   * The `advisor` plugin instances asked about each UI state its slices visit (issue #3293), by their names in the plugins
   * config. Absent: every advisor that runs. `[]`: none.
   */
  advisors?: string[];
}

export interface UiAuditSettings { on: boolean; drivers: { puppeteer: boolean; selenium: boolean }; targets: UiAuditTarget[] }
export const DEFAULT_UI_AUDIT_SETTINGS: UiAuditSettings = { on: true, drivers: { puppeteer: false, selenium: false }, targets: [] };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {});
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** A login page's path: from `/`, at most 200 characters, no query or fragment. */
const LOGIN_ROUTE = /^\/[A-Za-z0-9._~/-]{0,199}$/;
/** A monitor, advisor or UI check plugin instance's name, as the plugins config names it. */
const MONITOR = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** A template's name, as the vault names it (`TEMPLATE_NAME`, src/domain/access.ts). */
const TEMPLATE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const LOOPBACK = ['127.0.0.1', 'localhost'];

/** The target's browser server as set, or why it cannot be (part 6). */
function serverOf(raw: unknown): UiAuditTarget['server'] | string {
  const v = obj(raw);
  if (Object.keys(v).some((k) => k !== 'endpoint' && k !== 'template' && k !== 'command')) return 'server names only its endpoint, and for a box its template and command';
  if (typeof v.endpoint !== 'string') return 'server names its endpoint';
  const bad = endpointProblem(v.endpoint);
  if (bad) return `server endpoint: ${bad}`;
  if (v.template === undefined && v.command === undefined) return { endpoint: v.endpoint };
  if (typeof v.template !== 'string' || !TEMPLATE.test(v.template)) return 'server template must be a template\'s name: lower-case letters, digits, ., _ or -';
  if (typeof v.command !== 'string' || v.command.trim() === '' || v.command.length > 2000) return 'server command must be the browser server\'s command, 1 to 2000 characters';
  const u = new URL(v.endpoint);
  if (!LOOPBACK.includes(u.hostname)) return 'server endpoint: a box\'s browser server listens inside the box, on 127.0.0.1';
  if (u.port === '') return 'server endpoint: name the port the browser server listens on in the box';
  return { endpoint: v.endpoint, template: v.template, command: v.command.trim() };
}

/** A whole number in [min, max], `fallback` when unset; an error text otherwise. */
function int(v: unknown, field: string, min: number, max: number, fallback: number): number | string {
  if (v === undefined) return fallback;
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : `${field} must be a whole number from ${min} to ${max}`;
}
const words = (v: unknown, field: string): string[] | string =>
  v === undefined ? [] : Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim() !== '' && x.length <= 100)
    ? v.map((x: string) => x.trim().toLowerCase()) : `${field} must be a list of short texts`;

function baseUrlOf(v: unknown): string | undefined {
  try {
    const u = new URL(String(v));
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && !u.search && !u.hash
      ? `${u.origin}${u.pathname.replace(/\/+$/, '')}` : undefined;
  } catch { return undefined; }
}

function targetOf(raw: unknown, drivers: UiAuditSettings['drivers']): UiAuditTarget | string {
  const t = obj(raw), name = String(t.name ?? '');
  if (!NAME.test(name)) return `a target's name must be 1 to 40 lower-case letters, digits or -: ${JSON.stringify(t.name ?? '')}`;
  const bad = (why: string): string => `target ${name}: ${why}`;
  const baseUrl = baseUrlOf(t.baseUrl);
  if (!baseUrl) return bad('baseUrl must be an http or https URL with no user, password, query or fragment');
  const b = obj(t.budget);
  const nums = [int(t.everyMinutes, 'everyMinutes', 5, 1440, 60), int(b.seconds, 'budget.seconds', 30, 1800, 300),
    int(b.steps, 'budget.steps', 1, 500, 50), int(b.depth, 'budget.depth', 1, 20, 6), int(t.slowMs, 'slowMs', 100, 60_000, 3000)];
  const numErr = nums.find((n) => typeof n === 'string');
  if (numErr !== undefined) return bad(numErr as string);
  const [everyMinutes, seconds, steps, depth, slowMs] = nums as number[];
  const driver = (t.driver ?? 'playwright') as UiDriverId;
  if (!UI_DRIVERS.includes(driver)) return bad(`driver must be one of ${UI_DRIVERS.join(', ')}`);
  if (driver !== 'playwright' && !drivers[driver]) return bad(`the driver ${driver} is off`);
  if (t.checks !== undefined && !Array.isArray(t.checks)) return bad('checks must be a list');
  const checks = (t.checks ?? [...UI_AUDIT_CHECKS]) as unknown[];
  const unknown = checks.find((c) => typeof c !== 'string' || !MONITOR.test(c) || c === 'advisor');
  if (unknown !== undefined) return bad(`no such check: ${String(unknown)}; a check is a UI check plugin instance, by its name in the plugins config`);
  if (checks.length > 50) return bad('checks names at most 50 UI checks');
  const lists = [words(t.allow, 'allow'), words(t.deny, 'deny'), words(t.allowOrigins, 'allowOrigins')];
  const listErr = lists.find((l) => typeof l === 'string');
  if (listErr !== undefined) return bad(listErr as string);
  const [allow, deny, origins] = lists as string[][];
  const allowOrigins = origins!.map((o) => baseUrlOf(o) && new URL(o).origin);
  if (allowOrigins.some((o) => !o)) return bad('allowOrigins must be http or https origins');
  let login: UiAuditTarget['login'];
  if (t.login !== undefined) {
    const l = obj(t.login);
    if (Object.keys(l).some((k) => k !== 'vaultItem' && k !== 'route') || typeof l.vaultItem !== 'string' || !VAULT_SECRET_NAME.test(l.vaultItem)) {
      return bad('login names only its vaultItem (a vault secret of yours: a letter, then letters, digits, _, . or -) and its route');
    }
    if (l.route !== undefined && (typeof l.route !== 'string' || !LOGIN_ROUTE.test(l.route))) return bad('login route must be the login page\'s path, from /, with no query');
    login = { vaultItem: l.vaultItem, ...(l.route !== undefined ? { route: l.route as string } : {}) };
  }
  let deploy: UiAuditTarget['deploy'];
  if (t.deploy !== undefined) {
    const d = obj(t.deploy);
    const ok = Object.keys(d).every((k) => k === 'monitor' || k === 'target') && typeof d.monitor === 'string' && MONITOR.test(d.monitor)
      && typeof d.target === 'string' && d.target.trim() !== '' && d.target.length <= 500;
    if (!ok) return bad('deploy names only its monitor (a monitor plugin instance) and its target (1 to 500 characters)');
    deploy = { monitor: d.monitor as string, target: d.target as string };
  }
  let advisors: string[] | undefined;
  if (t.advisors !== undefined) {
    if (!Array.isArray(t.advisors) || t.advisors.length > 50 || !t.advisors.every((a) => typeof a === 'string' && MONITOR.test(a))) {
      return bad('advisors must be a list of advisor plugin instances, by their names in the plugins config');
    }
    advisors = [...new Set(t.advisors as string[])];
  }
  let server: UiAuditTarget['server'];
  if (t.server !== undefined) {
    const sv = serverOf(t.server);
    if (typeof sv === 'string') return bad(sv);
    server = sv;
  }
  return {
    name, baseUrl, on: t.on !== false, everyMinutes: everyMinutes!, budget: { seconds: seconds!, steps: steps!, depth: depth! },
    checks: [...new Set(checks as string[])], driver, allow: allow!, deny: deny!, allowOrigins: allowOrigins as string[], slowMs: slowMs!,
    ...(login ? { login } : {}), ...(deploy ? { deploy } : {}), ...(server ? { server } : {}), ...(advisors ? { advisors } : {}),
  };
}

/** Read the settings as saved or sent: defaults filled in, or the first error. */
export function parseUiAuditSettings(raw: unknown): { settings: UiAuditSettings } | { error: string } {
  const r = obj(raw), d = obj(r.drivers);
  const drivers = { puppeteer: d.puppeteer === true, selenium: d.selenium === true };
  if (r.targets !== undefined && !Array.isArray(r.targets)) return { error: 'targets must be a list' };
  const targets: UiAuditTarget[] = [];
  for (const raw of (r.targets as unknown[] | undefined) ?? []) {
    const t = targetOf(raw, drivers);
    if (typeof t === 'string') return { error: t };
    if (targets.some((x) => x.name === t.name)) return { error: `target ${t.name}: named twice` };
    targets.push(t);
  }
  return { settings: { on: r.on !== false, drivers, targets } };
}

/** Whether a target's next audit slice is due: the loop and the target on, and its cadence passed since its last slice. */
export function uiAuditDue(s: UiAuditSettings, t: UiAuditTarget, lastRunAt: string | undefined, now: Date): boolean {
  if (!s.on || !t.on) return false;
  return lastRunAt === undefined || now.getTime() - Date.parse(lastRunAt) >= t.everyMinutes * 60_000;
}
