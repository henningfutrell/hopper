// The browser-driver role (issue #3231 part 3, design.md "One plugin model", "The browser-driver role"): how the UI audit loop
// (issue #3232) reaches a browser. A browser driver plugin never starts a browser: it connects to a **browser server** that
// runs in a box or on Kubernetes (a Playwright or Puppeteer server, a Chrome DevTools endpoint, a WebDriver hub), at the
// endpoint its caller names, and answers each page as a **UI observation**. The hopper checks every answer against the same
// bounds as an audit slice's report (`UI_OBSERVATION`), so a plugin cannot fill the UI graph. Pure.
import { z } from 'zod';
import type { BrowserDriver } from './ui-audit-graph.ts';
import type { UiDriverId } from './ui-audit-settings.ts';

/**
 * The port of the `browser-driver` role. `browser`: the kind of browser server it speaks to, as a UI audit target names its
 * driver. `connect(endpoint)`: one new browser session on the server at `endpoint`; its caller closes it.
 */
export interface BrowserDriverPlugin {
  name: string;
  browser: UiDriverId;
  connect(endpoint: string): Promise<BrowserDriver>;
}

const text = (max: number) => z.string().max(max);
/** The most colors an observation names. */
export const MAX_COLORS = 64;
const element = z.strictObject({
  selector: text(500), kind: z.enum(['link', 'button', 'input', 'select', 'form', 'other']), name: text(300), role: text(100).optional(),
  href: text(2000).optional(), type: text(50).optional(), formAction: text(2000).optional(), method: text(20).optional(), enabled: z.boolean(),
});

/** A UI observation as the hopper keeps one: an audit slice's report and a browser driver's answer are checked by it. */
export const UI_OBSERVATION = z.strictObject({
  url: z.string().url().max(2000), status: z.number().int().min(0).max(999), title: text(300), loadMs: z.number().min(0).max(3_600_000),
  elements: z.array(element).max(1000), consoleErrors: z.array(text(2000)).max(100),
  failedRequests: z.array(z.strictObject({ url: text(2000), status: z.number().int().min(0).max(999) })).max(200),
  overflowX: z.boolean(), a11y: z.array(z.strictObject({ selector: text(500), rule: text(100) })).max(200),
  // Issue #3293, for the advisors: optional, so a driver or a report that does not measure them is still an observation.
  pageHeight: z.number().min(0).max(10_000_000).optional(), viewportHeight: z.number().min(0).max(100_000).optional(),
  colors: z.array(z.string().regex(/^#[0-9a-f]{6}$/, 'a color is #rrggbb')).max(MAX_COLORS).optional(),
});

/** Why `o` is no UI observation the hopper keeps; undefined: it is one. */
export function uiObservationProblem(o: unknown): string | undefined {
  if (typeof o !== 'object' || o === null) return 'no UI observation';
  const r = UI_OBSERVATION.safeParse(o);
  if (r.success) return undefined;
  const issue = r.error.issues[0]!;
  const where = issue.path.length ? issue.path.join('.') : (issue.code === 'unrecognized_keys' ? issue.keys.join(', ') : 'the observation');
  return `no UI observation: ${where}: ${issue.message}`;
}

/** The longest endpoint a caller names. */
export const MAX_ENDPOINT = 500;

/** Why `endpoint` is no browser server's address; undefined: it is one. Its user or password never goes in it. */
export function endpointProblem(endpoint: string): string | undefined {
  if (endpoint.length > MAX_ENDPOINT) return `an endpoint is at most ${MAX_ENDPOINT} characters`;
  let u: URL;
  try { u = new URL(endpoint); } catch { return 'an endpoint is a URL'; }
  if (!['ws:', 'wss:', 'http:', 'https:'].includes(u.protocol)) return 'an endpoint is a ws, wss, http or https URL';
  if (u.username || u.password) return 'an endpoint carries no user or password';
  return undefined;
}
