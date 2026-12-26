// The dashboard at laptop widths, in a browser (issue #3474): the built UI in Chromium, against the real daemon and the
// real database. The Lane timeline's legend pushed its window tabs past the card, which cut them off; the Usage panel's
// source tabs did the same. Only a real layout shows it, so happy-dom cannot test it. Needs the built UI (`npm run
// build:ui`) and a Chromium (test/support/local-browser.ts). Without either the test is skipped, and says why.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { chromiumPath } from '../support/local-browser.ts';

const UI_BUILT = existsSync(fileURLToPath(new URL('../../ui/dist/index.html', import.meta.url)));
const CHROMIUM = chromiumPath();
const SKIP = !UI_BUILT ? 'the UI is not built (npm run build:ui)' : !CHROMIUM ? 'no Chromium (HOPPER_TEST_CHROMIUM)' : undefined;
if (SKIP) console.warn(`dashboard-laptop-browser: skipped, ${SKIP}`);

const SOURCES = ['claude-plan', 'codex-plan', 'claude-plan-build'];
let a: TestApp;
let token: string;
let browser: Browser | undefined;
let cleanup: (() => void) | undefined;
/** Chromium's own temp dir, one level above the run's: its socket path must fit in 108 bytes, and the run's is deep. */
let browserTmp: string | undefined;

beforeAll(async () => {
  if (SKIP) return;
  browserTmp = mkdtempSync(join(dirname(tmpdir()), 'cr-'));
  browser = await chromium.launch({ executablePath: CHROMIUM!, env: { ...process.env, TMPDIR: browserTmp } });
  const db = tempDbPath();
  cleanup = db.cleanup;
  a = await startTestApp({ dbPath: db.dbPath });
  // A problem that holds every job: they stay in Waiting, with their actions.
  const at = new Date().toISOString();
  a.user().store.problems.create({ signature: 'machine down', title: 'Machine down', decision: 'hold', scope: {}, status: 'open', openedAt: at, updatedAt: at, general: false, jobIds: [] });
  for (let n = 1; n <= 4; n++) {
    a.user().store.jobs.create({ executor: 'test', payload: {} }, 50,
      { source: 'github', kind: 'github', key: `k${n}`, repo: 'acme/app', number: n, title: `A job with a title long enough to wrap in a third of the row, ${n}` });
  }
  token = await a.login();
});
afterAll(async () => {
  await browser?.close();
  await a?.stop();
  cleanup?.();
  if (browserTmp) rmSync(browserTmp, { recursive: true, force: true });
});

/** The dashboard at `width`, the sidebar open, with several usage sources. */
async function open(width: number): Promise<Page> {
  const context = await browser!.newContext({ viewport: { width, height: 800 } });
  await context.addInitScript((t) => localStorage.setItem('jh_session', t), token);
  await context.route((u) => u.hostname !== '127.0.0.1', (route) => route.abort());
  await context.route((u) => u.pathname === '/api/usage', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json() as object, sources: SOURCES.map((name) => ({ name })) } });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(`${a.url}/#dashboard`);
  await page.locator('[data-dashboard-panel=timeline] svg[role=img]').waitFor();
  await page.locator('[data-slot=waiting-actions] button').first().waitFor();
  await page.locator('[data-dashboard-panel=usage] [role=tab]').first().waitFor();
  return page;
}

/** What of the dashboard runs past the right edge of its card or of the window. */
const cutOff = (page: Page): Promise<string[]> => page.evaluate(() => {
  const out: string[] = [];
  for (const el of document.querySelectorAll('main [data-dashboard-panel], main [data-slot=card], main [data-slot=card] *')) {
    if (el.closest('.truncate, svg')) continue;
    const box = el.getBoundingClientRect();
    if (!box.width) continue;
    const card = el.parentElement!.closest('[data-slot=card]')?.getBoundingClientRect();
    const edge = Math.min(document.documentElement.clientWidth, card?.right ?? Infinity);
    if (box.right > edge + 0.5) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').slice(0, 30)}" ends at ${Math.round(box.right)}, its edge is ${Math.round(edge)}`);
  }
  return out;
});

describe.skipIf(SKIP !== undefined)('the dashboard at laptop widths (issue #3474)', () => {
  it.concurrent.each([1024, 1280, 1366, 1440, 1512])('cuts nothing off on the right at %i px', async (width) => {
    const page = await open(width);
    expect(await cutOff(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(await page.locator('aside').isVisible()).toBe(true);
    expect(await page.locator('[data-kpi]').count()).toBe(6);
    const timeline = page.locator('[data-dashboard-panel=timeline]');
    expect(await timeline.getByRole('tab').allTextContents()).toEqual(['1h', '6h', '24h']);
    // The legend shows, whole.
    expect(await timeline.getByText('waiting answer', { exact: true }).isVisible()).toBe(true);
    expect(await page.locator('[data-dashboard-panel=usage]').getByRole('tab').allTextContents()).toEqual(SOURCES);
    // The Waiting list scrolls in its card: its last job's actions come whole into view, and take the pointer.
    const last = page.locator('[data-slot=waiting-actions]').last().getByRole('button').last();
    await last.scrollIntoViewIfNeeded();
    await last.click({ trial: true });
    await page.context().close();
  });
});
