// One browser session of the puppeteer browser driver (issue #3232 part 8, design.md "UI audit loop"): a page of a Chrome
// reached by its DevTools endpoint, as the `BrowserDriver` port. It answers what the playwright driver answers: what the
// page shows (`observeDom`, read in the page), its URL, the status of its last document, how long it took, and the console
// errors, page errors and failed requests since the call before. A dialog is dismissed and a new window closed, so neither
// holds the page; its browser context takes no download.
import type { Page } from 'puppeteer-core';
import type { BrowserDriver, UiAction, UiObservation } from '../../../domain/ui-audit-graph.ts';
import { observeDom, type DomObservation } from '../observe-dom.ts';
import { FILL_TEXT, sessionLog } from '../session-log.ts';

/** How long the page may take to settle after an action: a click that navigates or fetches more. */
const SETTLE_MS = 2000;
const READ_TRIES = 3;

export interface SessionOptions {
  /** How long a navigation or an action may take. */
  timeoutMs: number;
  /** Ends the session. */
  close(): Promise<void>;
}

/** The `BrowserDriver` port on `page`. */
export function puppeteerSession(page: Page, o: SessionOptions): BrowserDriver {
  const log = sessionLog();
  let status = 0;
  page.setDefaultTimeout(o.timeoutMs);
  page.setDefaultNavigationTimeout(o.timeoutMs);

  page.on('console', (m) => { if (m.type() === 'error') log.error(m.text()); });
  page.on('pageerror', (e) => log.error(e instanceof Error ? e.message : String(e)));
  page.on('requestfailed', (r) => log.fail(r.url(), 0));
  page.on('response', (r) => {
    if (r.status() >= 400) log.fail(r.url(), r.status());
    if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) status = r.status();
  });
  page.on('dialog', (d) => { void d.dismiss().catch(() => undefined); });
  page.on('popup', (p) => { void p?.close().catch(() => undefined); });

  /** The page read in the page; read again after a navigation that started meanwhile. Nothing, after three tries. */
  const readDom = async (): Promise<DomObservation> => {
    for (let i = 0; i < READ_TRIES; i++) {
      try {
        return await page.evaluate(observeDom);
      } catch (e) {
        if (!/context was destroyed|navigat|detached/i.test((e as Error).message)) throw e;
        await page.waitForFunction(() => document.readyState === 'complete', { timeout: o.timeoutMs }).catch(() => undefined);
      }
    }
    return { title: '', elements: [], overflowX: false, a11y: [] };
  };
  const observe = async (started: number, asked?: string): Promise<UiObservation> => {
    const dom = await readDom();
    return { url: asked ?? page.url(), status, loadMs: Date.now() - started, ...dom, ...log.take() };
  };
  const settle = async (): Promise<void> => {
    await page.waitForNetworkIdle({ idleTime: 300, timeout: SETTLE_MS }).catch(() => undefined);
    await page.waitForFunction(() => document.readyState === 'complete', { timeout: o.timeoutMs }).catch(() => undefined);
  };

  return {
    async open(url) {
      log.take();
      status = 0;
      const started = Date.now();
      try {
        const r = await page.goto(url, { waitUntil: 'load' });
        status = r?.status() ?? 0;
      } catch (e) {
        // A page that does not load is a finding (status 0, at the URL asked), not a failure of the driver.
        log.error(`navigation failed: ${(e as Error).message.split('\n')[0]}`);
        status = 0;
        return observe(started, url);
      }
      await page.waitForNetworkIdle({ idleTime: 300, timeout: SETTLE_MS }).catch(() => undefined);
      return observe(started);
    },
    async act(action: UiAction) {
      const started = Date.now();
      const el = page.locator(action.selector).setTimeout(o.timeoutMs);
      switch (action.verb) {
        case 'follow':
        case 'click':
          await el.click();
          break;
        case 'fill':
          await el.fill(FILL_TEXT);
          break;
        case 'select': {
          const value = await page.$eval(action.selector, (s) => {
            const options = Array.from((s as HTMLSelectElement).options);
            return (options.find((x) => !x.disabled && x.value !== '' && !x.selected) ?? options[0])?.value ?? '';
          });
          await page.select(action.selector, value);
          break;
        }
        case 'submit':
          await page.$eval(action.selector, (f) => { (f as HTMLFormElement).requestSubmit(); });
          break;
      }
      await settle();
      return observe(started);
    },
    // Part 9: a login's field. The value goes to the page only: never logged, never in an observation.
    async fillSecret(selector: string, value: string) {
      await page.locator(selector).setTimeout(o.timeoutMs).fill(value);
    },
    close: () => o.close(),
  };
}
