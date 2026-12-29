// Needs you and the dashboard at 1440x900 and 1920x1080, in a browser (issue #3503): the built UI in Chromium, against the
// real daemon and the real database. Needs you shows only the kinds with something waiting, across the page's width, and the
// empty ones on request; the dashboard's Waiting panel keeps a job's title whole and its actions on one line; neither page
// shows yellow or an em-dash. Only a real layout shows it, so happy-dom cannot test it. Needs the built UI (`npm run
// build:ui`) and a Chromium (test/support/local-browser.ts). Without either the test is skipped, and says why. With
// HOPPER_TEST_SCREENSHOT_DIR set, it also writes each page's screenshot there, for a person to look at.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { colorFamilyOf } from '../../src/plugins/advisor/designer/rules.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { chromiumPath } from '../support/local-browser.ts';

const UI_BUILT = existsSync(fileURLToPath(new URL('../../ui/dist/index.html', import.meta.url)));
const CHROMIUM = chromiumPath();
const SKIP = !UI_BUILT ? 'the UI is not built (npm run build:ui)' : !CHROMIUM ? 'no Chromium (HOPPER_TEST_CHROMIUM)' : undefined;
if (SKIP) console.warn(`needs-you-dashboard-browser: skipped, ${SKIP}`);
const SHOTS = process.env.HOPPER_TEST_SCREENSHOT_DIR;

const SIZES = [[1440, 900], [1920, 1080]] as const;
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
  // An open problem that holds every job: it counts in Needs you's Failures, and the jobs stay in Waiting, with their actions.
  const at = new Date().toISOString();
  a.user().store.problems.create({ signature: 'machine down', title: 'Machine down', decision: 'hold', scope: {}, status: 'open', openedAt: at, updatedAt: at, general: false, jobIds: [] });
  for (let n = 1; n <= 3; n++) {
    a.user().store.jobs.create({ executor: 'test', payload: {} }, 50,
      { source: 'github', kind: 'github', key: `k${n}`, repo: 'acme/app', number: n, title: `Move the billing export to the new storage bucket and keep the old path readable, ${n}` });
  }
  token = await a.login();
});
afterAll(async () => {
  await browser?.close();
  await a?.stop();
  cleanup?.();
  if (browserTmp) rmSync(browserTmp, { recursive: true, force: true });
});

async function open(width: number, height: number, hash: string, ready: string): Promise<Page> {
  const context = await browser!.newContext({ viewport: { width, height } });
  await context.addInitScript((t) => localStorage.setItem('jh_session', t), token);
  await context.route((u) => u.hostname !== '127.0.0.1', (route) => route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(`${a.url}/${hash}`);
  await page.locator(ready).first().waitFor();
  return page;
}

const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true }); };

/** Every color the page paints in main (text, background, border, svg), as #rrggbb, read back from a canvas. */
const paintedColors = (page: Page): Promise<string[]> => page.evaluate(() => {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const hex = (css: string): string | undefined => {
    if (!css || css === 'none' || css === 'transparent' || css.startsWith('rgba(0, 0, 0, 0)')) return undefined;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data;
    if (!alpha) return undefined;
    return `#${[r!, g!, b!].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  };
  const out = new Set<string>();
  for (const el of document.querySelectorAll('main *')) {
    if (!(el as HTMLElement).getClientRects().length) continue;
    const s = getComputedStyle(el);
    for (const c of [s.color, s.backgroundColor, s.borderTopColor, s.fill, s.stroke]) { const h = hex(c); if (h) out.add(h); }
  }
  return [...out];
});

/** What of main runs past the right edge of the window. */
const pastTheEdge = (page: Page): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll('main *')]
  .filter((el) => !el.closest('.truncate, svg') && el.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5)
  .map((el) => `${el.tagName.toLowerCase()} "${(el.textContent ?? '').slice(0, 30)}"`));

async function noYellowNoDash(page: Page) {
  expect((await paintedColors(page)).filter((c) => colorFamilyOf(c) === 'yellow')).toEqual([]);
  // The page's own words. A reason the daemon wrote (a hold reason, an event's detail, why a lane is idle) is the daemon's text.
  const copy = await page.locator('main').evaluate((m) => {
    const c = m.cloneNode(true) as HTMLElement;
    for (const el of c.querySelectorAll('[data-slot=hold-reason], [data-slot=event-detail], [data-slot=idle-reason]')) el.remove();
    return c.textContent ?? '';
  });
  expect(copy).not.toContain('\u2014');
  expect(await pastTheEdge(page)).toEqual([]);
}

describe.skipIf(SKIP !== undefined)('Needs you and the dashboard on a laptop and a desktop screen (issue #3503)', () => {
  it.concurrent.each(SIZES)('Needs you at %ix%i: only what waits, across the width; the empty kinds on request', async (width, height) => {
    const page = await open(width, height, '#needs-you', '[data-slot=needs-you-waiting] [data-needs-you]');
    // Something waits: Failures counts the open problem. A kind with nothing waiting is not shown.
    expect(await page.locator('[data-slot=needs-you-waiting] [data-needs-you=failures]').isVisible()).toBe(true);
    expect(await page.locator('[data-needs-you=questions]').count()).toBe(0);
    // The list fills the page's width: no half of the screen left blank.
    const [list, main] = await Promise.all([page.locator('[data-slot=needs-you-waiting]').boundingBox(), page.locator('main').boundingBox()]);
    expect(list!.width).toBeGreaterThan(main!.width * 0.8);
    await noYellowNoDash(page);
    await shot(page, `needs-you-${width}x${height}`);
    // The empty kinds show on request, and go again.
    const toggle = page.locator('[data-slot=needs-you-show-empty]');
    expect(await toggle.textContent()).toMatch(/^Show empty categories \(\d+\)$/);
    await toggle.click();
    expect(await page.locator('[data-slot=needs-you-empty] [data-needs-you=questions]').isVisible()).toBe(true);
    await noYellowNoDash(page);
    await toggle.click();
    expect(await page.locator('[data-needs-you=questions]').count()).toBe(0);
    await page.context().close();
  });

  it.concurrent.each(SIZES)('the dashboard at %ix%i: whole titles in Waiting, its actions on one line, the KPIs on one line each', async (width, height) => {
    const page = await open(width, height, '#dashboard', '[data-slot=waiting-actions] button');
    // Lanes and Waiting take two thirds of their rows; Attention and Ended the third beside them.
    const box = (id: string) => page.locator(`[data-dashboard-panel=${id}]`).boundingBox();
    const [lanes, attention, waiting, ended] = await Promise.all(['lanes', 'attention', 'waiting', 'ended'].map(box));
    expect(lanes!.width).toBeGreaterThan(attention!.width * 1.8);
    expect(Math.round(lanes!.y)).toBe(Math.round(attention!.y));
    expect(waiting!.width).toBeGreaterThan(ended!.width * 1.8);
    expect(Math.round(waiting!.y)).toBe(Math.round(ended!.y));
    // Each KPI's sublabel is one line, not cut off.
    for (const sub of await page.locator('[data-kpi] [data-slot=kpi-sub]').all()) {
      const fits = await sub.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().height < 20);
      expect(fits, await sub.textContent() ?? '').toBe(true);
    }
    // A waiting job's title is whole, and its shown actions sit on one line.
    const rows = await page.locator('[data-dashboard-panel=waiting] [data-job-group=waiting]').all();
    expect(rows.length).toBe(3);
    for (const row of rows) {
      const title = row.locator('[title^="Move the billing export"] > div').first();
      expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const tops = await row.locator('[data-slot=waiting-actions] > :visible').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
      expect(tops.length).toBeGreaterThan(0);
      expect(new Set(tops).size, `actions on ${new Set(tops).size} lines`).toBe(1);
    }
    await noYellowNoDash(page);
    await shot(page, `dashboard-${width}x${height}`);
    // More shows the other actions; the row then may wrap, as a person asked for them.
    await rows[0]!.getByRole('button', { name: 'More' }).click();
    expect(await rows[0]!.getByRole('button', { name: 'Reject' }).isVisible()).toBe(true);
    await page.context().close();
  });
});
