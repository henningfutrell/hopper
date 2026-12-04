// One browser session of the selenium browser driver (issue #3232 part 8, design.md "UI audit loop"): a WebDriver session,
// as the `BrowserDriver` port. It answers what the other drivers answer. WebDriver has no network events, so the page
// answers the status of its document and its failed requests from its own resource timing (`requestsOf`, read in the page:
// a request with no answer has no status there, and shows as a console error only), and the console and page errors come
// from the browser log of a Chromium browser (Chrome, Edge; Firefox keeps none). A dialog is dismissed by the session's
// capability, and a new window closed.
import type { WebDriver } from 'selenium-webdriver';
import type { BrowserDriver, UiAction, UiObservation } from '../../../domain/ui-audit-graph.ts';
import { observeDom, type DomObservation } from '../observe-dom.ts';
import { FILL_TEXT, sessionLog } from '../session-log.ts';

/** How long to give a click to start a navigation before the page is read. */
const SETTLE_MS = 300;
const READ_TRIES = 3;

export interface SessionOptions {
  /** How long a navigation or an action may take. */
  timeoutMs: number;
  /** Whether the browser keeps a browser log WebDriver reads (a Chromium browser). */
  browserLog: boolean;
}

/**
 * The text of a browser log message of Chrome or Edge: past its source (a URL, then its line and column, or `-`), and a
 * console message of one text unquoted, as the other drivers answer it.
 */
export function consoleTextOf(message: string): string {
  const m = /^\S+ (?:\d+:\d+|-) ([\s\S]*)$/.exec(message);
  const text = m ? m[1]! : message;
  if (/^"(?:[^"\\]|\\.)*"$/.test(text)) {
    try { return JSON.parse(text) as string; } catch { /* not one JSON text */ }
  }
  return text;
}

interface Requests { status: number; failed: { url: string; status: number }[] }

/**
 * The status of the page's document and the requests that failed since the last read of this document, from its own
 * resource timing. Sent to the browser as its source, so it uses nothing outside its own body. The count read so far stays
 * on the window, so a new document starts again from none.
 */
export function requestsOf(): Requests {
  type Timing = PerformanceResourceTiming & { responseStatus?: number };
  const w = window as unknown as { __hopperUiAuditSeen?: number };
  const nav = performance.getEntriesByType('navigation')[0] as Timing | undefined;
  const status = nav?.responseStatus ?? 0;
  const resources = performance.getEntriesByType('resource') as Timing[];
  const first = w.__hopperUiAuditSeen === undefined;
  const since = resources.slice(w.__hopperUiAuditSeen ?? 0);
  w.__hopperUiAuditSeen = resources.length;
  const failed = since.filter((r) => (r.responseStatus ?? 0) >= 400).map((r) => ({ url: r.name, status: r.responseStatus! }));
  if (first && nav && status >= 400) failed.unshift({ url: nav.name, status });
  return { status, failed: failed.slice(0, 200) };
}

/** The `BrowserDriver` port on the WebDriver session `driver`. */
export async function seleniumSession(driver: WebDriver, o: SessionOptions): Promise<BrowserDriver> {
  const { By, logging, until } = await import('selenium-webdriver');
  const log = sessionLog();
  const main = await driver.getWindowHandle();
  let status = 0;

  /** The browser log since the last read: its errors, as console errors. */
  const readLog = async (): Promise<void> => {
    if (!o.browserLog) return;
    const entries = await driver.manage().logs().get(logging.Type.BROWSER).catch(() => []);
    for (const e of entries) if (e.level.value >= logging.Level.SEVERE.value) log.error(consoleTextOf(e.message));
  };
  const readRequests = async (): Promise<void> => {
    const r = await driver.executeScript<Requests>(requestsOf).catch(() => undefined);
    if (!r) return;
    status = r.status;
    for (const f of r.failed) log.fail(f.url, f.status);
  };
  /** The page read in the page; read again after a navigation that started meanwhile. Nothing, after three tries. */
  const readDom = async (): Promise<DomObservation> => {
    for (let i = 0; i < READ_TRIES; i++) {
      try {
        return await driver.executeScript<DomObservation>(observeDom);
      } catch (e) {
        if (!/stale|detached|navigat|unload|no such window/i.test((e as Error).message)) throw e;
        await loaded();
      }
    }
    return { title: '', elements: [], overflowX: false, a11y: [] };
  };
  const loaded = (): Promise<unknown> =>
    driver.wait(async () => (await driver.executeScript('return document.readyState')) === 'complete', o.timeoutMs).catch(() => undefined);
  /** Closes each window but the session's own, and comes back to it. */
  const closeOthers = async (): Promise<void> => {
    const handles = await driver.getAllWindowHandles();
    if (handles.length < 2) return;
    for (const h of handles) {
      if (h === main) continue;
      await driver.switchTo().window(h).then(() => driver.close()).catch(() => undefined);
    }
    await driver.switchTo().window(main);
  };
  const observe = async (started: number, asked?: string): Promise<UiObservation> => {
    await readRequests();
    const dom = await readDom();
    await readLog();
    const url = asked ?? await driver.getCurrentUrl();
    return { url, status, loadMs: Date.now() - started, ...dom, ...log.take() };
  };

  return {
    async open(url) {
      await readLog();
      log.take();
      status = 0;
      const started = Date.now();
      try {
        await driver.get(url);
      } catch (e) {
        // A page that does not load is a finding (status 0, at the URL asked), not a failure of the driver.
        log.error(`navigation failed: ${(e as Error).message.split('\n')[0]}`);
        status = 0;
        return { ...(await observe(started, url)), status: 0 };
      }
      const seen = await observe(started);
      if (seen.status === 0) {
        // Chrome shows its own error page for a page that does not load, and WebDriver says nothing of it.
        return { ...seen, url, consoleErrors: [`navigation failed: no answer from ${url}`, ...seen.consoleErrors].slice(0, 100) };
      }
      return seen;
    },
    async act(action: UiAction) {
      const started = Date.now();
      const el = await driver.wait(until.elementLocated(By.css(action.selector)), o.timeoutMs);
      switch (action.verb) {
        case 'follow':
        case 'click':
          await el.click();
          break;
        case 'fill':
          await el.clear();
          await el.sendKeys(FILL_TEXT);
          break;
        case 'select': {
          const index = await driver.executeScript<number>((s: HTMLSelectElement) => {
            const i = Array.from(s.options).findIndex((x) => !x.disabled && x.value !== '' && !x.selected);
            return i < 0 ? 0 : i;
          }, el);
          const options = await el.findElements(By.css('option'));
          await options[index]?.click();
          break;
        }
        case 'submit':
          await driver.executeScript((f: HTMLFormElement) => { f.requestSubmit(); }, el);
          break;
      }
      await driver.sleep(SETTLE_MS);
      await closeOthers();
      await loaded();
      return observe(started);
    },
    // Part 9: a login's field. The value goes to the page only: never logged, never in an observation.
    async fillSecret(selector: string, value: string) {
      const el = await driver.wait(until.elementLocated(By.css(selector)), o.timeoutMs);
      await el.clear();
      await el.sendKeys(value);
    },
    close: () => driver.quit(),
  };
}
