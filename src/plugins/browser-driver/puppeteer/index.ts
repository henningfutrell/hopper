// puppeteer (issue #3232 part 8, design.md "UI audit loop"): a browser driver of the UI audit loop, the alternative for a
// Chrome or Chromium reached by its DevTools endpoint. It never starts a browser: it connects, through Puppeteer's own client
// (`puppeteer-core`), to the DevTools endpoint the runner names — a Chromium in a browser box started with
// `--remote-debugging-port`, or one on Kubernetes — and opens one page in a new browser context per session. It is a
// target's driver only while an admin turned the puppeteer driver on (Settings → UI audit). The client is loaded at the
// first connect, so a hopper that names no puppeteer instance never loads it.
import type { BrowserContext, ConnectOptions } from 'puppeteer-core';
import type { BrowserDriverPlugin } from '../../../domain/plugin-browser-drivers.ts';
import type { PluginDefinition } from '../../sdk.ts';
import { puppeteerSession } from './session.ts';

/** The Puppeteer version of the client. */
export const PUPPETEER_VERSION = '25.18.1';

export interface PuppeteerOptions { width: number; height: number }

/** How long a connection, a navigation or an action may take: below the plugin slot's 60 s, so the driver answers why. */
const TIMEOUT_MS = 30_000;

/** How the client reaches `endpoint`: an http endpoint by the browser URL it answers, a ws endpoint as it is. */
export const connectOptionsOf = (endpoint: string): Pick<ConnectOptions, 'browserURL' | 'browserWSEndpoint'> =>
  /^wss?:/.test(endpoint) ? { browserWSEndpoint: endpoint } : { browserURL: endpoint };

export const puppeteerPlugin: PluginDefinition<'browser-driver', PuppeteerOptions> = {
  id: 'puppeteer',
  role: 'browser-driver',
  describe: 'Drives a Chrome DevTools endpoint in a browser box or on Kubernetes, the UI audit loop\'s Puppeteer driver',
  options: (z) => z.strictObject({
    width: z.number().int().min(320).max(3840).default(1280).meta({ description: 'the viewport width, in pixels' }),
    height: z.number().int().min(320).max(2160).default(800).meta({ description: 'the viewport height, in pixels' }),
  }),
  async detect() {
    return { status: 'available', detail: `Puppeteer ${PUPPETEER_VERSION}: reach a Chrome or Chromium by its DevTools endpoint` };
  },
  create(ctx, o): BrowserDriverPlugin {
    return {
      name: ctx.instanceName,
      browser: 'puppeteer',
      async connect(endpoint) {
        const { default: puppeteer } = await import('puppeteer-core');
        const browser = await puppeteer.connect({ ...connectOptionsOf(endpoint), protocolTimeout: TIMEOUT_MS, defaultViewport: null });
        let context: BrowserContext | undefined;
        try {
          context = await browser.createBrowserContext({ downloadBehavior: { policy: 'deny' } });
          const page = await context.newPage();
          await page.setViewport({ width: o.width, height: o.height });
          await page.setBypassServiceWorker(true);
          return puppeteerSession(page, {
            timeoutMs: TIMEOUT_MS,
            // The browser is the server's, and may serve other sessions: close only this session's context.
            close: async () => { await context?.close().catch(() => undefined); await browser.disconnect(); },
          });
        } catch (e) {
          await context?.close().catch(() => undefined);
          await browser.disconnect().catch(() => undefined);
          throw e;
        }
      },
    };
  },
};

export default puppeteerPlugin;
