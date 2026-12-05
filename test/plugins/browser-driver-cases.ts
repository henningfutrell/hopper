// The cases every browser driver of the UI audit loop passes (issue #3232 parts 7 and 8): a session on a real browser server
// answers the same UI observations of the same target app, whichever library drives it, so the explorer never changes. A
// driver's test starts its own browser server on loopback, as a browser box's would be, and runs these cases against it;
// with no browser on the machine it skips them, and says why.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserDriver } from '../../src/domain/ui-audit-graph.ts';
import { parseUiAuditSettings } from '../../src/domain/ui-audit-settings.ts';
import { logIn } from '../../src/ui-audit/login.ts';

const PAGES: Record<string, string> = {
  '/': `<html lang="en"><head><title>Home</title></head><body>
    <a href="/jobs">Jobs</a><a href="/missing">Old page</a>
    <button id="more" onclick="document.getElementById('extra').hidden = false">Show more</button>
    <button id="ask" onclick="if (confirm('Sure?')) location.href = '/jobs'">Ask</button>
    <div id="extra" hidden><a href="/extra">Extra</a></div>
    <label for="q">Filter</label><input id="q" type="search">
    <form id="f" method="get" action="/jobs"><input name="q" aria-label="Query"></form>
    <script>console.error('boom'); fetch('/api/broken');</script>
  </body></html>`,
  '/jobs': '<html lang="en"><head><title>Jobs</title></head><body><a href="/">Home</a></body></html>',
  // Issue #3293: a page three screens tall with a yellow banner, for the advisors' measures.
  '/tall': '<html lang="en"><head><title>Tall</title></head><body style="margin:0;background:#ffffff;color:#111111"><div style="background:#ffd400">Sale</div><div style="height:3000px">Body</div></body></html>',
  // Part 9: a login form; the session cookie it sets opens `/account`.
  '/login': `<html lang="en"><head><title>Sign in</title></head><body>
    <form id="login" method="post" action="/session"><label for="user">Email</label><input id="user" type="email" name="user">
    <label for="pass">Password</label><input id="pass" type="password" name="pass"><button>Sign in</button></form>
  </body></html>`,
};
/** The login the login page takes (part 9). */
const USER = 'qa@example.test', PASSWORD = 'pw-test-only-1';

export interface DriverCases {
  /** The driver's name, for the describe line. */
  name: string;
  /** Starts the browser server; answers why it cannot (no browser here), else undefined. */
  start(): Promise<string | undefined>;
  stop(): Promise<void>;
  /** One new session of the driver on the started server. */
  session(): Promise<BrowserDriver>;
}

/** The cases, against a target app this file serves on loopback. */
export function browserDriverCases(c: DriverCases): void {
  let app: Server | undefined;
  let base = '';
  let skip: string | undefined;

  beforeAll(async () => {
    app = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0]!;
      if (path === '/api/broken') { res.writeHead(500).end(); return; }
      if (path === '/session' && req.method === 'POST') {
        let body = '';
        req.on('data', (c: Buffer) => { body += c.toString(); });
        req.on('end', () => {
          const f = new URLSearchParams(body);
          if (f.get('user') === USER && f.get('pass') === PASSWORD) res.writeHead(303, { location: '/account', 'set-cookie': 'session=ok; Path=/; HttpOnly' }).end();
          else res.writeHead(303, { location: '/login' }).end();
        });
        return;
      }
      if (path === '/account') {
        const in_ = (req.headers.cookie ?? '').includes('session=ok');
        res.writeHead(in_ ? 200 : 401, { 'content-type': 'text/html' }).end(`<html lang="en"><head><title>${in_ ? 'Account' : 'Signed out'}</title></head><body></body></html>`);
        return;
      }
      const body = PAGES[path];
      res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body ?? '<html><title>Not found</title></html>');
    });
    await new Promise<void>((r) => app!.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    skip = await c.start();
    if (skip) console.warn(`${c.name}: browser test skipped, ${skip}`);
  }, 60_000);

  afterAll(async () => {
    await c.stop();
    await new Promise<void>((r) => (app ? app.close(() => r()) : r()));
  }, 30_000);

  describe(`a ${c.name} session on a browser server`, () => {
    it('answers what the page shows, its errors and its failed requests', async (ctx) => {
      if (skip) return ctx.skip();
      const d = await c.session();
      try {
        const o = await d.open(`${base}/`);
        expect(o).toMatchObject({ url: `${base}/`, status: 200, title: 'Home', overflowX: false });
        expect(o.elements.map((e) => e.name)).toEqual(expect.arrayContaining(['Jobs', 'Old page', 'Show more', 'Ask', 'Filter']));
        expect(o.elements.find((e) => e.name === 'Extra')).toBeUndefined();
        expect(o.consoleErrors).toContain('boom');
        expect(o.failedRequests).toContainEqual({ url: `${base}/api/broken`, status: 500 });
        const missing = await d.open(`${base}/missing`);
        expect(missing.status).toBe(404);
        expect(missing.consoleErrors.filter((e) => e === 'boom')).toEqual([]);
      } finally {
        await d.close();
      }
    }, 60_000);

    it('measures the page\'s height against its viewport\'s and the colors it shows (issue #3293)', async (ctx) => {
      if (skip) return ctx.skip();
      const d = await c.session();
      try {
        const o = await d.open(`${base}/tall`);
        expect(o.pageHeight).toBeGreaterThan(3000);
        expect(o.viewportHeight).toBeGreaterThan(0);
        expect(o.colors).toEqual(expect.arrayContaining(['#ffffff', '#111111', '#ffd400']));
      } finally {
        await d.close();
      }
    }, 60_000);

    it('takes each action and answers the page after it; a dialog is dismissed', async (ctx) => {
      if (skip) return ctx.skip();
      const d = await c.session();
      try {
        await d.open(`${base}/`);
        const more = await d.act({ verb: 'click', selector: '#more' });
        expect(more.elements.map((e) => e.name)).toContain('Extra');
        const asked = await d.act({ verb: 'click', selector: '#ask' });
        expect(asked.url).toBe(`${base}/`);
        await d.act({ verb: 'fill', selector: '#q' });
        const followed = await d.act({ verb: 'follow', selector: more.elements.find((e) => e.name === 'Jobs')!.selector });
        expect(followed).toMatchObject({ url: `${base}/jobs`, status: 200, title: 'Jobs' });
        await d.open(`${base}/`);
        const sent = await d.act({ verb: 'submit', selector: '#f' });
        expect(sent.url).toMatch(new RegExp(`^${base}/jobs\\?q=`));
      } finally {
        await d.close();
      }
    }, 60_000);

    it('fills a login form with fillSecret, and the session it opens stays in the browser (part 9)', async (ctx) => {
      if (skip) return ctx.skip();
      const parsed = parseUiAuditSettings({ targets: [{ name: 'app', baseUrl: base, login: { vaultItem: 'APP_LOGIN' } }] });
      if ('error' in parsed) throw new Error(parsed.error);
      const t = parsed.settings.targets[0]!;
      const d = await c.session();
      try {
        await expect(logIn(d, t, { username: USER, password: 'not-the-password' })).rejects.toThrow(/did not go through/);
        await logIn(d, t, { username: USER, password: PASSWORD });
        expect(await d.open(`${base}/account`)).toMatchObject({ status: 200, title: 'Account' });
      } finally {
        await d.close();
      }
      // A new session holds no cookie of the one before.
      const fresh = await c.session();
      try {
        expect(await fresh.open(`${base}/account`)).toMatchObject({ status: 401 });
      } finally {
        await fresh.close();
      }
    }, 60_000);

    it('answers a page that does not load as status 0, not a failure', async (ctx) => {
      if (skip) return ctx.skip();
      const d = await c.session();
      try {
        const o = await d.open('http://127.0.0.1:1/');
        expect(o).toMatchObject({ url: 'http://127.0.0.1:1/', status: 0 });
        expect(o.consoleErrors.some((e) => e.startsWith('navigation failed'))).toBe(true);
      } finally {
        await d.close();
      }
    }, 60_000);
  });
}
