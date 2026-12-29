// The Usage pages in a browser (issue #3501): Usage, Resources, Tokens (part 2) and Settings, Usage alerts, in Chromium at 1440x900 and
// 1920x1080, against the real daemon and the real database. Usage's cards stretched to their column's height and left
// empty boxes hundreds of pixels tall, and the alert rules filled a page 13,832 px tall. Only a real layout shows it, so
// happy-dom cannot test it. Each page: nothing runs past the window's right edge, no card is much taller than what it
// holds, and the rules are one table. A screenshot of each is kept (HOPPER_TEST_SHOTS, else the run's temp dir). Needs the built UI (`npm run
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
if (SKIP) console.warn(`usage-pages-browser: skipped, ${SKIP}`);

const SOURCES = ['claude-plan', 'codex-plan', 'claude-plan-build'];
const alert = (id: string, rule: string, jobId: string) => ({
  id, rule, kind: 'runaway', severity: 'warning', metric: 'calls', windowMinutes: 10, action: 'notify', subject: `job:${jobId}`, jobId, repo: 'acme/app',
  period: '', threshold: 200, used: 240, cap: 200, unit: 'calls', base: `${rule}|${jobId}`, key: id, text: 'The job made 240 model calls in 10 minutes.',
  raisedAt: new Date(Date.now() - 60_000).toISOString(),
});
const ALERTS = [alert('a1', 'runaway-calls', 'j1'), alert('a2', 'runaway-calls', 'j2'), alert('a3', 'runaway-repeats', 'j1')];

let a: TestApp;
let token: string;
let browser: Browser | undefined;
let cleanup: (() => void) | undefined;
/** Chromium's own temp dir, one level above the run's: its socket path must fit in 108 bytes, and the run's is deep. */
let browserTmp: string | undefined;
let shots: string | undefined;

beforeAll(async () => {
  if (SKIP) return;
  browserTmp = mkdtempSync(join(dirname(tmpdir()), 'cr-'));
  // HOPPER_TEST_SHOTS keeps the screenshots for a person to look at; else they go with the run's temp dir.
  shots = process.env.HOPPER_TEST_SHOTS ?? mkdtempSync(join(tmpdir(), 'usage-shots-'));
  browser = await chromium.launch({ executablePath: CHROMIUM!, env: { ...process.env, TMPDIR: browserTmp } });
  const db = tempDbPath();
  cleanup = db.cleanup;
  a = await startTestApp({ dbPath: db.dbPath });
  token = await a.login();
});
afterAll(async () => {
  await browser?.close();
  await a?.stop();
  cleanup?.();
  if (browserTmp) rmSync(browserTmp, { recursive: true, force: true });
});

/** `hash` at `width` x `height`, with several usage sources and open alerts, once `ready` shows. */
async function open(hash: string, width: number, height: number, ready: string): Promise<Page> {
  const context = await browser!.newContext({ viewport: { width, height } });
  await context.addInitScript((t) => localStorage.setItem('jh_session', t), token);
  await context.route((u) => u.hostname !== '127.0.0.1', (route) => route.abort());
  await context.route((u) => u.pathname === '/api/usage', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json() as object, sources: SOURCES.map((name) => ({ name })) } });
  });
  // The daemon's own answer, so it carries the hopper's headers, with open alerts in it.
  await context.route((u) => u.pathname === '/api/usage/alerts', async (route) => route.fulfill({ response: await route.fetch(), json: { alerts: ALERTS } }));
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(`${a.url}/${hash}`);
  await page.locator(ready).first().waitFor();
  // The reads after the first paint (history, callers) settle.
  await page.waitForLoadState('networkidle');
  return page;
}

/** What of the page runs past the window's right edge. */
const cutOff = (page: Page): Promise<string[]> => page.evaluate(() => {
  const edge = document.documentElement.clientWidth;
  const out: string[] = [];
  for (const el of document.querySelectorAll('main *')) {
    if (el.closest('.truncate, svg, .overflow-x-auto')) continue;
    const box = el.getBoundingClientRect();
    if (box.width && box.right > edge + 0.5) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').slice(0, 30)}" ends at ${Math.round(box.right)}, the edge is ${edge}`);
  }
  return out;
});

/** Each open card whose body holds less than it is tall, by more than `slack` px: an empty, stretched box. */
const voids = (page: Page, slack = 48): Promise<string[]> => page.evaluate((s) => {
  const out: string[] = [];
  for (const body of document.querySelectorAll<HTMLElement>('main [data-slot=card] > [data-slot=panel-body]')) {
    const kids = [...body.children].map((c) => c.getBoundingClientRect()).filter((r) => r.height > 0);
    if (!kids.length) continue;
    const style = getComputedStyle(body);
    const inner = body.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const held = Math.max(...kids.map((r) => r.bottom)) - Math.min(...kids.map((r) => r.top));
    const title = body.parentElement!.querySelector('h2')?.textContent ?? '?';
    if (inner - held > s) out.push(`${title}: ${Math.round(inner - held)} px empty`);
  }
  return out;
}, slack);

const SIZES = [[1440, 900], [1920, 1080]] as const;
const PAGES = [
  { hash: '#usage', ready: '[data-slot=usage-alert-group]' },
  { hash: '#usage/resources', ready: '[data-slot=card]' },
  { hash: '#usage/tokens', ready: '[data-slot=financials-group]' },
  { hash: '#settings/usage-alerts', ready: '[data-slot=usage-alert-rule]' },
] as const;

describe.skipIf(SKIP !== undefined)('the Usage pages at desktop sizes (issue #3501)', () => {
  it.concurrent.each(SIZES.flatMap(([w, h]) => PAGES.map((p) => ({ ...p, w, h }))))('$hash at $w x $h: no overflow, no empty stretched card', async ({ hash, ready, w, h }) => {
    const page = await open(hash, w, h, ready);
    expect(await cutOff(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(w);
    expect(await voids(page)).toEqual([]);
    await page.screenshot({ path: join(shots!, `${hash.slice(1).replace(/\//g, '-')}-${w}x${h}.png`), fullPage: true });
    if (hash === '#usage') {
      // The open alerts, one row per rule; the settings that moved to Settings are not here.
      expect(await page.locator('[data-slot=usage-alert-group]').count()).toBe(2);
      expect(await page.getByText('Claude Analytics API', { exact: true }).count()).toBe(0);
      expect(await page.getByText('Lane effect', { exact: true }).count()).toBe(0);
    }
    if (hash === '#usage/tokens') {
      // Part 2: one select for the group and one for the range, no rows of pills, and no dollar figure.
      expect(await page.locator('[role=group][aria-label="Group by"]').count()).toBe(0);
      expect(await page.locator('select[data-slot=financials-range]').count()).toBe(1);
      expect(await page.locator('main').textContent()).not.toMatch(/\$\d/);
    }
    if (hash === '#settings/usage-alerts') {
      // The rules are one table, and no rule's fields are open: the page is short.
      expect(await page.locator('[data-slot=usage-alert-form-rule]').count()).toBe(0);
      expect(await page.locator('[data-slot=usage-alert-rule]').count()).toBeGreaterThan(10);
      expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(5000);
    }
    await page.context().close();
  });
});
