// playwright (issue #3232 part 7, design.md "UI audit loop"): the built-in browser driver of the UI audit loop. It never
// starts a browser: it connects, through Playwright's own client (`playwright-core`), to a Playwright browser server
// (`playwright run-server`) at the endpoint the runner names — in a browser box, or on Kubernetes — and opens one page in a
// new browser context per session. The page is read in the browser (`../observe-dom.ts`, shared by every driver), so the server needs nothing but
// Playwright. The client and the server must be the same Playwright version (`PLAYWRIGHT_VERSION`; the box image
// `scripts/browser-server/Dockerfile` is built with it). The client is loaded at the first connect, so a hopper that names no
// playwright instance never loads it.
import type { BrowserDriverPlugin } from '../../../domain/plugin-browser-drivers.ts';
import type { PluginDefinition } from '../../sdk.ts';
import { playwrightSession } from './session.ts';

/** The Playwright version of the client; a browser server must run the same one. */
export const PLAYWRIGHT_VERSION = '1.64.0';

export interface PlaywrightOptions { engine: 'chromium' | 'firefox' | 'webkit'; width: number; height: number }

/** How long a navigation or an action may take: below the plugin slot's 60 s, so the driver answers why. */
const TIMEOUT_MS = 30_000;

/** A ws URL for the client: an http endpoint is the same server. */
export const wsEndpointOf = (endpoint: string): string => endpoint.replace(/^http(s?):/, 'ws$1:');

export const playwrightPlugin: PluginDefinition<'browser-driver', PlaywrightOptions> = {
  id: 'playwright',
  role: 'browser-driver',
  describe: 'Drives a Playwright browser server in a browser box or on Kubernetes, the UI audit loop\'s default driver',
  options: (z) => z.strictObject({
    engine: z.enum(['chromium', 'firefox', 'webkit']).default('chromium')
      .meta({ description: 'the browser the server starts for each session' }),
    width: z.number().int().min(320).max(3840).default(1280).meta({ description: 'the viewport width, in pixels' }),
    height: z.number().int().min(320).max(2160).default(800).meta({ description: 'the viewport height, in pixels' }),
  }),
  async detect() {
    return { status: 'available', detail: `Playwright ${PLAYWRIGHT_VERSION}: run its browser server with the same version` };
  },
  create(ctx, o): BrowserDriverPlugin {
    return {
      name: ctx.instanceName,
      browser: 'playwright',
      async connect(endpoint) {
        const pw = await import('playwright-core');
        const browser = await pw[o.engine].connect(wsEndpointOf(endpoint), { timeout: TIMEOUT_MS });
        try {
          const context = await browser.newContext({ viewport: { width: o.width, height: o.height }, acceptDownloads: false, serviceWorkers: 'block' });
          const page = await context.newPage();
          return playwrightSession(page, { timeoutMs: TIMEOUT_MS, close: () => browser.close() });
        } catch (e) {
          await browser.close().catch(() => undefined);
          throw e;
        }
      },
    };
  },
};

export default playwrightPlugin;
