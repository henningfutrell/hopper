// `npm run screenshots:check` (issue #3505): starts the busy demo hopper (demo.ts), opens Machines, Sources, Vault, Plugins
// and Settings at 1920x1080 and 1440x900 in Playwright's Chromium, writes a full-page screenshot of each, and checks the layout:
// - the page's cards reach across the page: no narrow column pinned to the left with the rest of the width empty;
// - no word of a machine's facts (an environment variable's name, a byte unit) breaks across two lines;
// - no em-dash in the page's text;
// - no yellow in its text, backgrounds or borders.
// Each failed check is printed, and the run exits 1. Needs what `npm run screenshots` needs (capture.ts): the built UI,
// a Chromium (SCREENSHOTS_CHROMIUM, for example /usr/bin/chromium) and Postgres (HOPPER_TEST_POSTGRES_URL, else docker).
// SCREENSHOTS_OUT names the folder for the screenshots; by default, the work dir's layout-check folder.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import { startDemo } from './demo.ts';

const VIEWPORTS = [{ width: 1920, height: 1080 }, { width: 1440, height: 900 }];
const PAGES = ['#machines/machines', '#sources', '#vault', '#plugins', '#settings'];
/** The least share of the page's width its cards reach to. */
const MIN_REACH = 0.9;
const OUT = process.env.SCREENSHOTS_OUT ?? join(process.cwd(), '.layout-check');

/** What the page measures of itself: run in the browser, so it names only the DOM. */
interface Measure { reach: number; brokenWords: string[]; emDashes: string[]; yellow: string[] }

function measure(): Measure {
  const main = document.querySelector('main')!;
  const box = (document.querySelector('[data-slot="page"]') ?? main).getBoundingClientRect();
  const style = getComputedStyle(main);
  const left = box.left + (main.contains(document.querySelector('[data-slot="page"]')) ? 0 : parseFloat(style.paddingLeft));
  const right = box.right - (main.contains(document.querySelector('[data-slot="page"]')) ? 0 : parseFloat(style.paddingRight));
  const cards = [...main.querySelectorAll<HTMLElement>('[data-slot="card"], table, nav')].filter((e) => e.offsetParent !== null);
  const widest = Math.max(0, ...cards.map((c) => c.getBoundingClientRect().right));
  const reach = cards.length ? (widest - left) / (right - left) : 1;

  // A word of a machine's facts whose box takes more than one line.
  const brokenWords: string[] = [];
  for (const dd of main.querySelectorAll('[data-slot="machine-facts"] dd')) {
    const walker = document.createTreeWalker(dd, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent ?? '';
      for (const m of text.matchAll(/\S+/g)) {
        const r = document.createRange();
        r.setStart(n, m.index);
        r.setEnd(n, m.index + m[0].length);
        const tops = new Set([...r.getClientRects()].map((x) => Math.round(x.top)));
        if (tops.size > 1) brokenWords.push(m[0]);
      }
    }
  }

  const emDashes = (main.innerText.match(/.{0,30}\u2014.{0,30}/g) ?? []).slice(0, 10);

  // A colour as the screen draws it (Chromium answers oklch() as it was written): a pixel of a canvas painted with it. Then
  // the yellow test on its hue: real chroma, between amber and yellow-green.
  const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })!;
  const seen = new Map<string, number | undefined>();
  const hue = (c: string): number | undefined => {
    if (seen.has(c)) return seen.get(c);
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 1, 1);
    const [r8, g8, b8, a8] = ctx.getImageData(0, 0, 1, 1).data;
    let h: number | undefined;
    if (a8! > 25) {
      const [r, g, b] = [r8! / 255, g8! / 255, b8! / 255];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      if (max - min >= 0.15) {
        const x = max === r ? ((g - b) / (max - min)) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4;
        h = (x * 60 + 360) % 360;
      }
    }
    seen.set(c, h);
    return h;
  };
  const yellow: string[] = [];
  for (const e of main.querySelectorAll<HTMLElement>('*')) {
    if (e.offsetParent === null) continue;
    const s = getComputedStyle(e);
    for (const [prop, c] of [['color', s.color], ['background', s.backgroundColor], ['border', s.borderTopColor]] as const) {
      const h = hue(c);
      // HSL hue 40-70 is amber to yellow; orange-red warnings sit below it.
      if (h !== undefined && h >= 40 && h <= 70 && (prop !== 'border' || parseFloat(s.borderTopWidth) > 0)) {
        yellow.push(`${prop} ${c}: ${(e.innerText || e.tagName).slice(0, 40)}`);
        break;
      }
    }
    if (yellow.length >= 10) break;
  }
  return { reach, brokenWords, emDashes, yellow };
}

async function check(page: Page, hash: string, name: string): Promise<string[]> {
  await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForTimeout(2000);
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
  const m = await page.evaluate(measure);
  const problems: string[] = [];
  if (m.reach < MIN_REACH) problems.push(`its cards reach ${Math.round(m.reach * 100)}% of the page's width, less than ${MIN_REACH * 100}%`);
  if (m.brokenWords.length) problems.push(`words break across lines: ${m.brokenWords.join(', ')}`);
  if (m.emDashes.length) problems.push(`em-dashes: ${m.emDashes.join(' | ')}`);
  if (m.yellow.length) problems.push(`yellow: ${m.yellow.join(' | ')}`);
  return problems.map((p) => `${name}: ${p}`);
}

mkdirSync(OUT, { recursive: true });
if (!process.env.HOPPER_TEST_POSTGRES_URL) throw new Error('screenshots:check needs HOPPER_TEST_POSTGRES_URL');
const demo = await startDemo({ log: () => {} });
const browser = await chromium.launch({ executablePath: process.env.SCREENSHOTS_CHROMIUM || undefined });
const problems: string[] = [];
try {
  const token = await demo.app.login();
  for (const viewport of VIEWPORTS) {
    const context = await browser.newContext({ viewport, colorScheme: 'dark', locale: 'en-US', timezoneId: 'UTC' });
    await context.addInitScript((t) => localStorage.setItem('jh_session', t), token);
    await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
    const page = await context.newPage();
    await page.goto(`${demo.url}/`);
    await page.waitForLoadState('networkidle').catch(() => {});
    for (const hash of PAGES) problems.push(...await check(page, hash, `${hash.slice(1).replaceAll('/', '-')}-${viewport.width}x${viewport.height}`));
    await context.close();
  }
} finally {
  await browser.close();
  await demo.stop();
}
console.log(`screenshots in ${OUT}`);
for (const p of problems) console.log(p);
console.log(problems.length ? `${problems.length} layout problems` : 'layout checks pass');
process.exit(problems.length ? 1 : 0);
