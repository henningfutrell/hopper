// A browser or browser server a browser driver's test starts on loopback (issue #3232 part 8), as a browser box would. Each is
// found on this machine, or named by a variable; with none here the test is skipped and says why. Their own temp dir sits one
// level above the run's, so Chromium's socket paths stay short (#506).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright-core';

/** The first of `names` on PATH, or undefined. */
function onPath(names: string[]): string | undefined {
  for (const n of names) {
    const r = spawnSync('sh', ['-c', `command -v ${n}`], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return undefined;
}

/** A Chromium for a test: HOPPER_TEST_CHROMIUM, Playwright's own, or one on PATH. */
export function chromiumPath(): string | undefined {
  if (process.env.HOPPER_TEST_CHROMIUM) return process.env.HOPPER_TEST_CHROMIUM;
  try {
    const pw = chromium.executablePath();
    if (pw && existsSync(pw)) return pw;
  } catch { /* none installed */ }
  return onPath(['chromium', 'chromium-browser', 'google-chrome']);
}

export interface LocalServer { endpoint: string; stop(): Promise<void> }

/** Waits for `pattern` in the process's output; answers its first group. */
function waitFor(p: ChildProcess, pattern: RegExp, what: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`${what} did not start in 20 s: ${out.slice(-300)}`)), 20_000);
    const read = (b: Buffer): void => {
      out += b.toString();
      const m = pattern.exec(out);
      if (m) { clearTimeout(timer); resolve(m[1]!); }
    };
    p.stdout?.on('data', read);
    p.stderr?.on('data', read);
    p.once('error', (e) => { clearTimeout(timer); reject(e); });
    p.once('exit', (code) => { clearTimeout(timer); reject(new Error(`${what} ended with ${code}: ${out.slice(-300)}`)); });
  });
}

const ended = (p: ChildProcess): Promise<void> => new Promise((r) => {
  if (p.exitCode !== null || p.signalCode !== null) { r(); return; }
  p.once('exit', () => r());
  p.kill('SIGTERM');
});

/** A Chromium with its DevTools endpoint on loopback: the browser server of a puppeteer target. Its endpoint is http. */
export async function startDevTools(): Promise<LocalServer | string> {
  const bin = chromiumPath();
  if (!bin) return 'no Chromium (HOPPER_TEST_CHROMIUM, Playwright\'s, or chromium on PATH)';
  const dir = mkdtempSync(join(dirname(tmpdir()), 'cdp-'));
  const p = spawn(bin, ['--headless', '--no-sandbox', '--no-first-run', '--disable-gpu', '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0', `--user-data-dir=${join(dir, 'profile')}`, 'about:blank'], { env: { ...process.env, TMPDIR: dir } });
  try {
    const ws = await waitFor(p, /DevTools listening on (ws:\/\/\S+)/, 'Chromium');
    const u = new URL(ws);
    return { endpoint: `http://${u.host}`, stop: async () => { await ended(p); rmSync(dir, { recursive: true, force: true }); } };
  } catch (e) {
    await ended(p);
    rmSync(dir, { recursive: true, force: true });
    return `Chromium did not start: ${(e as Error).message.split('\n')[0]}`;
  }
}

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const s = createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const port = (s.address() as { port: number }).port; s.close(() => resolve(port)); });
});

/** A ChromeDriver on loopback: the WebDriver server of a selenium target, as a Selenium hub would be. */
export async function startWebDriver(): Promise<LocalServer | string> {
  const bin = process.env.HOPPER_TEST_CHROMEDRIVER ?? onPath(['chromedriver']);
  if (!bin) return 'no ChromeDriver (HOPPER_TEST_CHROMEDRIVER, or chromedriver on PATH)';
  const dir = mkdtempSync(join(dirname(tmpdir()), 'wd-'));
  const port = await freePort();
  const p = spawn(bin, [`--port=${port}`], { env: { ...process.env, TMPDIR: dir } });
  try {
    await waitFor(p, /(started successfully)/, 'ChromeDriver');
    return { endpoint: `http://127.0.0.1:${port}`, stop: async () => { await ended(p); rmSync(dir, { recursive: true, force: true }); } };
  } catch (e) {
    await ended(p);
    rmSync(dir, { recursive: true, force: true });
    return `ChromeDriver did not start: ${(e as Error).message.split('\n')[0]}`;
  }
}
