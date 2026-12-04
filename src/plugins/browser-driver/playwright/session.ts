// One browser session of the playwright browser driver (issue #3232 part 7, design.md "UI audit loop"): a page of a
// browser on a Playwright browser server, as the `BrowserDriver` port. Each `open` and `act` answers a UI observation:
// what the page shows (`observeDom`, read in the page), its URL, the status of its last document, how long it took, and the
// console errors, page errors and failed requests since the call before. A dialog is dismissed and a new window closed,
// so neither holds the page; nothing is downloaded.
import type { Page } from 'playwright-core';
import type { BrowserDriver, UiAction, UiObservation } from '../../../domain/ui-audit-graph.ts';
import { observeDom, type DomObservation } from '../observe-dom.ts';

/** The text a fill types: harmless, and plainly the audit's. */
export const FILL_TEXT = 'hopper ui audit';
/** How long the page may take to settle after an action, past its load: a click that fetches more. */
const SETTLE_MS = 2000;
const READ_TRIES = 3, MAX_ERRORS = 100, MAX_FAILED = 200, MAX_TEXT = 2000;

const clip = (s: string): string => s.slice(0, MAX_TEXT);

export interface SessionOptions {
  /** How long a navigation or an action may take. */
  timeoutMs: number;
  /** Ends the session: closes its browser connection. */
  close(): Promise<void>;
}

/** The `BrowserDriver` port on `page`. */
export function playwrightSession(page: Page, o: SessionOptions): BrowserDriver {
  let errors: string[] = [];
  let failed: { url: string; status: number }[] = [];
  let status = 0;
  const error = (text: string): void => { if (errors.length < MAX_ERRORS) errors.push(clip(text)); };
  const fail = (url: string, code: number): void => { if (failed.length < MAX_FAILED) failed.push({ url: clip(url), status: code }); };

  page.on('console', (m) => { if (m.type() === 'error') error(m.text()); });
  page.on('pageerror', (e) => error(e.message));
  page.on('requestfailed', (r) => fail(r.url(), 0));
  page.on('response', (r) => {
    if (r.status() >= 400) fail(r.url(), r.status());
    if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) status = r.status();
  });
  page.on('dialog', (d) => { void d.dismiss().catch(() => undefined); });
  page.on('popup', (p) => { void p.close().catch(() => undefined); });
  page.on('download', (d) => { void d.cancel().catch(() => undefined); });

  /** The page read in the page; read again after a navigation that started meanwhile. Nothing, after three tries. */
  const readDom = async (): Promise<DomObservation> => {
    for (let i = 0; i < READ_TRIES; i++) {
      try {
        return await page.evaluate(observeDom);
      } catch (e) {
        if (!/context was destroyed|navigat/i.test((e as Error).message)) throw e;
        await page.waitForLoadState('load', { timeout: o.timeoutMs }).catch(() => undefined);
      }
    }
    return { title: '', elements: [], overflowX: false, a11y: [] };
  };
  const observe = async (started: number, asked?: string): Promise<UiObservation> => {
    const dom = await readDom();
    const obs: UiObservation = { url: asked ?? page.url(), status, loadMs: Date.now() - started, ...dom, consoleErrors: errors, failedRequests: failed };
    errors = [];
    failed = [];
    return obs;
  };
  const settle = async (): Promise<void> => {
    await page.waitForLoadState('load', { timeout: o.timeoutMs }).catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: SETTLE_MS }).catch(() => undefined);
  };

  return {
    async open(url) {
      errors = [];
      failed = [];
      status = 0;
      const started = Date.now();
      try {
        const r = await page.goto(url, { waitUntil: 'load', timeout: o.timeoutMs });
        status = r?.status() ?? 0;
      } catch (e) {
        // A page that does not load is a finding (status 0, at the URL asked), not a failure of the driver.
        error(`navigation failed: ${(e as Error).message.split('\n')[0]}`);
        status = 0;
        return observe(started, url);
      }
      await page.waitForLoadState('networkidle', { timeout: SETTLE_MS }).catch(() => undefined);
      return observe(started);
    },
    async act(action: UiAction) {
      const started = Date.now();
      const el = page.locator(action.selector).first();
      const timeout = o.timeoutMs;
      switch (action.verb) {
        case 'follow':
        case 'click':
          await el.click({ timeout });
          break;
        case 'fill':
          await el.fill(FILL_TEXT, { timeout });
          break;
        case 'select': {
          const index = await el.evaluate((s) => {
            const i = Array.from((s as HTMLSelectElement).options).findIndex((x) => !x.disabled && x.value !== '' && !x.selected);
            return i < 0 ? 0 : i;
          }, undefined, { timeout });
          await el.selectOption({ index }, { timeout });
          break;
        }
        case 'submit':
          await el.evaluate((f) => { (f as HTMLFormElement).requestSubmit(); }, undefined, { timeout });
          break;
      }
      await settle();
      return observe(started);
    },
    close: () => o.close(),
  };
}
