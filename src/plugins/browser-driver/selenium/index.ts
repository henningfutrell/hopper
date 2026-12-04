// selenium (issue #3232 part 8, design.md "UI audit loop"): a browser driver of the UI audit loop, the alternative for a
// WebDriver server — a Selenium hub or node, or a ChromeDriver — in a browser box or on Kubernetes. It never starts a browser
// itself: it asks the WebDriver server at the endpoint the runner names, through Selenium's own client (`selenium-webdriver`),
// for one new session, and ends that session at close. It is a target's driver only while an admin turned the selenium
// driver on (Settings → UI audit). The client is loaded at the first connect, so a hopper that names no selenium instance
// never loads it.
import type { BrowserDriverPlugin } from '../../../domain/plugin-browser-drivers.ts';
import type { PluginDefinition } from '../../sdk.ts';
import { seleniumSession } from './session.ts';

export { consoleTextOf } from './session.ts';

/** The Selenium version of the client: it speaks W3C WebDriver, so a server of another version takes it. */
export const SELENIUM_VERSION = '4.53.0';

export interface SeleniumOptions { browserName: 'chrome' | 'firefox' | 'MicrosoftEdge'; width: number; height: number; headless: boolean }

/** How long a navigation or a script may take: below the plugin slot's 60 s, so the driver answers why. */
const TIMEOUT_MS = 30_000;

/** The WebDriver server's URL: WebDriver is reached over http or https only. */
export function serverUrlOf(endpoint: string): string {
  if (!/^https?:/.test(endpoint)) throw new Error(`a WebDriver server is reached over http or https, not ${endpoint.split(':')[0]}`);
  return endpoint;
}

/** The session's capabilities: dialogs dismissed, no download, and the browser log of a Chromium browser kept. */
export function capabilitiesOf(o: SeleniumOptions): Record<string, unknown> {
  const caps: Record<string, unknown> = { browserName: o.browserName, unhandledPromptBehavior: 'dismiss', pageLoadStrategy: 'normal' };
  if (o.browserName === 'firefox') {
    // Firefox keeps no browser log for WebDriver, and its downloads stay on the browser server, never on the hopper's host.
    caps['moz:firefoxOptions'] = { args: o.headless ? ['-headless'] : [] };
    return caps;
  }
  const chromium = { args: [...(o.headless ? ['--headless=new'] : []), '--no-first-run'], prefs: { download_restrictions: 3 } };
  if (o.browserName === 'chrome') { caps['goog:chromeOptions'] = chromium; caps['goog:loggingPrefs'] = { browser: 'ALL' }; }
  else { caps['ms:edgeOptions'] = chromium; caps['ms:loggingPrefs'] = { browser: 'ALL' }; }
  return caps;
}

export const seleniumPlugin: PluginDefinition<'browser-driver', SeleniumOptions> = {
  id: 'selenium',
  role: 'browser-driver',
  describe: 'Drives a WebDriver server (a Selenium hub or node) in a browser box or on Kubernetes, the UI audit loop\'s Selenium driver',
  options: (z) => z.strictObject({
    browserName: z.enum(['chrome', 'firefox', 'MicrosoftEdge']).default('chrome')
      .meta({ description: 'the browser the WebDriver server starts for each session' }),
    width: z.number().int().min(320).max(3840).default(1280).meta({ description: 'the window width, in pixels' }),
    height: z.number().int().min(320).max(2160).default(800).meta({ description: 'the window height, in pixels' }),
    headless: z.boolean().default(true).meta({ description: 'ask for a browser with no window: off for a node with a virtual display' }),
  }),
  async detect() {
    return { status: 'available', detail: `Selenium ${SELENIUM_VERSION}: reach a WebDriver server (a Selenium hub or node)` };
  },
  create(ctx, o): BrowserDriverPlugin {
    return {
      name: ctx.instanceName,
      browser: 'selenium',
      async connect(endpoint) {
        const url = serverUrlOf(endpoint);
        const { Builder } = await import('selenium-webdriver');
        const driver = new Builder().usingServer(url).withCapabilities(capabilitiesOf(o)).build();
        await driver.getSession();
        try {
          await driver.manage().setTimeouts({ pageLoad: TIMEOUT_MS, script: TIMEOUT_MS, implicit: 0 });
          await driver.manage().window().setRect({ width: o.width, height: o.height });
          return await seleniumSession(driver, { timeoutMs: TIMEOUT_MS, browserLog: o.browserName !== 'firefox' });
        } catch (e) {
          await driver.quit().catch(() => undefined);
          throw e;
        }
      },
    };
  },
};

export default seleniumPlugin;
