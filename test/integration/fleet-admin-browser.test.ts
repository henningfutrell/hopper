// Machines, Sources, Vault, Plugins and Settings at 1440x900 and 1920x1080, in a browser (issue #3505): the built UI in Chromium,
// against the real daemon and the real database. Each page uses the width it has: no narrow column pinned to the left with the
// rest of the screen empty. A machine's facts break between words, never inside a name or a byte unit; the Vault's secrets are
// one table; Plugins has a search and role tabs; Settings has no second sidebar beside the app's own. No page shows yellow or an
// em-dash. Only a real layout shows it, so happy-dom cannot test it. Needs the built UI (`npm run build:ui`) and a Chromium
// (test/support/local-browser.ts). Without either the test is skipped, and says why. With HOPPER_TEST_SCREENSHOT_DIR set, it also
// writes each page's screenshot there, for a person to look at.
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
if (SKIP) console.warn(`fleet-admin-browser: skipped, ${SKIP}`);
const SHOTS = process.env.HOPPER_TEST_SCREENSHOT_DIR;

const SIZES = [[1440, 900], [1920, 1080]] as const;
const SECRETS = ['KUBE_TOKEN', 'GRAFANA_API_KEY', 'DEPLOY_SSH_KEY'];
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
  // No machines section: one local machine, the case where a card was pinned to half the width.
  a = await startTestApp({ dbPath: db.dbPath });
  token = await a.login();
  for (const name of SECRETS) {
    const r = await a.ui('/ui/api/vault', { action: 'set', name, scope: 'lab cluster, read-only', value: `value-of-${name}` }, { token });
    expect(r.status).toBe(200);
  }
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

/** The width the page's content has: the page slot inside main, as the shell lays it out. */
const pageWidth = async (page: Page): Promise<number> => (await page.locator('[data-slot=page]').boundingBox())!.width;
const widthOf = async (page: Page, selector: string): Promise<number> => (await page.locator(selector).first().boundingBox())!.width;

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

/** The words of a machine's facts that take more than one line: a name or a byte unit broken in two. */
const brokenWords = (page: Page): Promise<string[]> => page.evaluate(() => {
  const broken: string[] = [];
  for (const dd of document.querySelectorAll('[data-slot=machine-facts] dd')) {
    const walker = document.createTreeWalker(dd, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      for (const m of (n.textContent ?? '').matchAll(/\S+/g)) {
        const r = document.createRange();
        r.setStart(n, m.index);
        r.setEnd(n, m.index + m[0].length);
        if (new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1) broken.push(m[0]);
      }
    }
  }
  return broken;
});

async function noYellowNoDash(page: Page) {
  expect((await paintedColors(page)).filter((c) => colorFamilyOf(c) === 'yellow')).toEqual([]);
  expect(await page.locator('main').evaluate((m) => (m.textContent ?? '').match(/.{0,30}\u2014.{0,30}/g) ?? [])).toEqual([]);
}

describe.skipIf(SKIP !== undefined)('Machines, Sources, Vault, Plugins and Settings on a laptop and a desktop screen (issue #3505)', () => {
  it.concurrent.each(SIZES)('Machines at %ix%i: one machine across the width, its facts whole', async (width, height) => {
    const page = await open(width, height, '#machines/machines', '[data-slot=machine-cards] [data-slot=machine-facts]');
    expect(await widthOf(page, '[data-slot=machine-cards] [data-slot=card]')).toBeGreaterThan(await pageWidth(page) * 0.95);
    expect(await brokenWords(page)).toEqual([]);
    await noYellowNoDash(page);
    await shot(page, `machines-${width}x${height}`);
    await page.context().close();
  });

  it.concurrent.each(SIZES)('Sources at %ix%i: the GitHub account across the width', async (width, height) => {
    const page = await open(width, height, '#sources', '[data-connected-account=github]');
    const account = page.locator('[data-slot=card]').filter({ has: page.locator('[data-connected-account=github]') }).first();
    expect((await account.boundingBox())!.width).toBeGreaterThan(await pageWidth(page) * 0.95);
    await noYellowNoDash(page);
    await shot(page, `sources-${width}x${height}`);
    await page.context().close();
  });

  it.concurrent.each(SIZES)('Vault at %ix%i: the secrets as one table across the width, a row each', async (width, height) => {
    const page = await open(width, height, '#vault', '[data-slot=vault-secrets] [data-secret]');
    expect(await page.locator('[data-slot=vault-secrets] [data-secret]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-secret')))).toEqual(expect.arrayContaining(SECRETS));
    expect(await widthOf(page, '[data-slot=vault-secrets]')).toBeGreaterThan(await pageWidth(page) * 0.9);
    // Every panel of the page takes its width: none pinned to the left at half of it.
    const widths = await page.locator('main [data-slot=card]').evaluateAll((cards) => cards.map((c) => c.getBoundingClientRect().width));
    expect(Math.min(...widths)).toBeGreaterThan(await pageWidth(page) * 0.95);
    // One line of text a row, with its scope under the name: far shorter than a card each.
    for (const row of await page.locator('[data-slot=vault-secrets] [data-secret]').all()) expect((await row.boundingBox())!.height).toBeLessThan(90);
    await noYellowNoDash(page);
    await shot(page, `vault-${width}x${height}`);
    await page.context().close();
  });

  it.concurrent.each(SIZES)('Plugins at %ix%i: a search and role tabs find a plugin; the role blocks fold under All', async (width, height) => {
    const page = await open(width, height, '#plugins', '[data-plugin-search]');
    const shipped = () => page.locator('[data-shipped-plugin]').count();
    const all = await shipped();
    expect(all).toBeGreaterThan(5);
    // The shipped plugins sit in columns: two side by side share a row.
    const tops = await page.locator('[data-shipped-plugin]').evaluateAll((els) => els.slice(0, 2).map((e) => Math.round(e.getBoundingClientRect().top)));
    expect(tops[0]).toBe(tops[1]);
    await noYellowNoDash(page);
    await shot(page, `plugins-${width}x${height}`);
    await page.locator('[data-plugin-search]').fill('codex');
    expect(await shipped()).toBeLessThan(all);
    expect(await page.locator('[data-shipped-plugin=codex]').isVisible()).toBe(true);
    await page.locator('[data-plugin-search]').fill('');
    await page.locator('[data-plugin-tab=executor]').click();
    expect(await page.locator('[data-plugin-tab=executor]').getAttribute('aria-selected')).toBe('true');
    expect(await page.locator('select[name="add-plugin-executor"]').isVisible()).toBe(true);
    expect(await page.locator('[data-plugin-tab=notifier]').getAttribute('aria-selected')).toBe('false');
    await page.context().close();
  });

  it.concurrent.each(SIZES)('Settings at %ix%i: its groups as tabs above the section, which takes the width', async (width, height) => {
    const page = await open(width, height, '#settings/routing', '[data-settings-tab]');
    const [nav, content] = await Promise.all([page.locator('[data-slot=settings-nav]').boundingBox(), page.locator('[data-slot=settings-content]').boundingBox()]);
    expect(content!.y).toBeGreaterThan(nav!.y + nav!.height - 1);
    expect(content!.width).toBeGreaterThan(await pageWidth(page) * 0.95);
    // The section's own panels reach across that width too: their narrow cap does not apply in Settings.
    const right = Math.max(...await page.locator('[data-slot=settings-content] [data-slot=card]').evaluateAll((cards) => cards.map((c) => c.getBoundingClientRect().right)));
    expect(right - content!.x).toBeGreaterThan(content!.width * 0.95);
    expect(await page.locator('[data-settings-tab=jobs]').getAttribute('aria-selected')).toBe('true');
    await noYellowNoDash(page);
    await shot(page, `settings-${width}x${height}`);
    await page.locator('[data-settings-tab=github]').click();
    await page.waitForURL(/#settings\/yolo-mode$/);
    await page.locator('[data-settings-group=github]').waitFor({ state: 'visible', timeout: 5000 });
    await page.context().close();
  });
});
