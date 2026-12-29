// The app's shell on the key routes at 1440x900 and 1920x1080, in a browser (issue #3502): the built UI in Chromium, against
// the real daemon and the real database. On every route: no yellow anywhere on the page (header, sidebar, badges, content); no
// em-dash in the text the page shows; the header is one row that does not wrap or overflow; the page takes the width of main,
// not a narrow column pinned to the left; and no raw ISO timestamp in the text. Only a real layout shows it, so happy-dom
// cannot test it. Needs the built UI (`npm run build:ui`) and a Chromium (test/support/local-browser.ts). Without either the
// test is skipped, and says why. With HOPPER_TEST_SCREENSHOT_DIR set, it also writes each page's screenshot there.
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
if (SKIP) console.warn(`ui-shell-browser: skipped, ${SKIP}`);
const SHOTS = process.env.HOPPER_TEST_SCREENSHOT_DIR;

const SIZES = [[1440, 900], [1920, 1080]] as const;
/** The key routes: the ones the issue names, and the other pages of the sidebar. `job` is the seeded job's page. */
const ROUTES = [
  'needs-you', 'dashboard', 'jobs', 'jobs/queue', 'jobs/waiting-room', 'questions', 'parked', 'intake', 'pull-requests',
  'proposals', 'research', 'failures', 'sources', 'machines', 'machines/logins', 'vault', 'approvals/access-requests',
  'ask/direct-queries', 'health', 'usage', 'usage/resources', 'activity', 'users-access', 'plugins', 'skills', 'settings',
  'artifacts', 'reports', 'tagged', 'search', 'infra', 'topology', 'agent-calls', 'activity/decisions', 'jobs/planned-work',
  'jobs/grades', 'usage/financials', 'machines/accounts', 'approvals/pending-approvals', 'ask', 'job',
] as const;
let a: TestApp;
let token: string;
let jobId: string;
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
  // Jobs of each priority, so the header, the sidebar's counts and the high pills have something to show.
  for (const [n, priority] of [[1, 90], [2, 50], [3, 10]] as const) {
    const job = a.user().store.jobs.create({ executor: 'test', payload: {} }, priority,
      { source: 'github', kind: 'github', key: `k${n}`, repo: 'acme/app', number: n, title: `Move the billing export to the new bucket, ${n}` });
    jobId ??= job.id;
  }
  token = await a.login();
});
afterAll(async () => {
  await browser?.close();
  await a?.stop();
  cleanup?.();
  if (browserTmp) rmSync(browserTmp, { recursive: true, force: true });
});

async function open(width: number, height: number, hash: string): Promise<Page> {
  const context = await browser!.newContext({ viewport: { width, height } });
  await context.addInitScript((t) => localStorage.setItem('jh_session', t), token);
  await context.route((u) => u.hostname !== '127.0.0.1', (route) => route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(`${a.url}/#${hash}`);
  await page.locator('[data-slot=page]').waitFor();
  // Loaded: the skeleton is gone and the page has content of its own.
  await page.waitForFunction(() => !document.querySelector('[data-slot=page] [data-slot=skeleton]') && (document.querySelector('[data-slot=page]')?.textContent ?? '').trim().length > 0);
  await page.waitForTimeout(300);
  return page;
}

/** Every color the page paints (text, background, border, svg), with the element that paints it, read back from a canvas. */
const paintedColors = (page: Page): Promise<{ color: string; where: string }[]> => page.evaluate(() => {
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
  const out = new Map<string, string>();
  for (const el of document.querySelectorAll('body *')) {
    if (!(el as HTMLElement).getClientRects().length) continue;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden') continue;
    for (const c of [s.color, s.backgroundColor, s.borderTopColor, s.fill, s.stroke]) {
      const h = hex(c);
      if (h && !out.has(h)) out.set(h, `${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).slice(0, 60)} "${(el.textContent ?? '').trim().slice(0, 30)}"`);
    }
  }
  return [...out].map(([color, where]) => ({ color, where }));
});

describe.skipIf(SKIP !== undefined)('the shell on the key routes, on a laptop and a desktop screen (issue #3502)', () => {
  const cases = ROUTES.flatMap((r) => SIZES.map(([w, h]) => [r, w, h] as const));
  it.concurrent.each(cases)('#%s at %ix%i: no yellow, no em-dash, one header row, the full width', async (route, width, height) => {
    const page = await open(width, height, route === 'job' ? `job/${jobId}` : route);
    const yellow = (await paintedColors(page)).filter((c) => colorFamilyOf(c.color) === 'yellow');
    expect(yellow).toEqual([]);
    const text = await page.locator('body').innerText();
    expect(text.match(/.{0,30}\u2014.{0,30}/g) ?? []).toEqual([]);
    expect(text.match(/.{0,20}\d{4}-\d\d-\d\dT\d\d:\d\d.{0,20}/g) ?? []).toEqual([]);
    // The header: one row of its fixed height, nothing in it cut off or pushed past its right edge.
    const header = await page.locator('header').evaluate((h) => {
      const row = h.firstElementChild as HTMLElement;
      return { height: h.getBoundingClientRect().height, overflow: row.scrollWidth - row.clientWidth };
    });
    expect(header.height).toBeLessThan(64);
    expect(header.overflow).toBeLessThanOrEqual(0);
    // The page takes main's width, up to 1440 px, centred: no empty band beside a narrow column.
    const fill = await page.evaluate(() => {
      const main = document.querySelector('main')!;
      const slot = document.querySelector('[data-slot=page]')!.getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(main).paddingLeft) + parseFloat(getComputedStyle(main).paddingRight);
      const room = Math.min(1440, main.getBoundingClientRect().width - pad);
      // The widest block the view shows (the notices above it span the page on every route, so they do not count): a view
      // whose every block is narrow is a column pinned to the left.
      let right = slot.left;
      for (const el of document.querySelectorAll('[data-slot=view] > *, [data-slot=view] > * > *, [data-slot=view] > * > * > *')) {
        const r = el.getBoundingClientRect();
        if (r.width && r.height) right = Math.max(right, r.right);
      }
      return { slot: slot.width / room, used: (right - slot.left) / slot.width };
    });
    expect(fill.slot).toBeGreaterThan(0.99);
    expect(fill.used).toBeGreaterThan(0.75);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${route.replace('/', '-')}-${width}x${height}.png`), fullPage: true });
    await page.context().close();
  });
});
