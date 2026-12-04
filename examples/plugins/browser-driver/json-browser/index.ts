// A browser driver: the UI audit loop reaches a browser through it. It never starts a browser. It talks to a browser service
// that runs in a box or on Kubernetes, at the endpoint the loop's runner names, over a small JSON protocol:
//   POST <endpoint>/sessions                 → { id }
//   POST <endpoint>/sessions/<id>/open { url }    → a UI observation
//   POST <endpoint>/sessions/<id>/act  { verb, selector } → a UI observation
//   POST <endpoint>/sessions/<id>/fill-secret { selector, value } → 204 (a target's login: the service never logs the value)
//   DELETE <endpoint>/sessions/<id>
// The service wraps Playwright (or Puppeteer, or Selenium) in the box; `browser` says which, as a UI audit target names it.
//   browserDrivers: [ { name: playwright, plugin: json-browser, options: { browser: playwright } } ]
import type { BrowserDriver, PluginDefinition, UiObservation } from 'hopper/plugin';

export default {
  id: 'json-browser',
  role: 'browser-driver',
  describe: 'Drives a browser service in a box over a small JSON protocol',
  version: '1.0.0', // the plugin's own version, shown in the UI
  contract: 1, // the plugin contract it is written for (design.md "One plugin model")
  options: (z) => z.object({ browser: z.enum(['playwright', 'puppeteer', 'selenium']).default('playwright') }),
  async detect() {
    return { status: 'available' };
  },
  create(ctx, options) {
    const call = async (url: string, method: string, body?: object): Promise<unknown> => {
      const res = await fetch(url, {
        method, signal: AbortSignal.timeout(50_000),
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
      if (!res.ok) throw new Error(`the browser service answered ${res.status}`);
      return res.status === 204 ? undefined : res.json();
    };
    return {
      name: ctx.instanceName,
      browser: options.browser,
      async connect(endpoint: string): Promise<BrowserDriver> {
        const base = endpoint.replace(/\/+$/, '');
        const { id } = (await call(`${base}/sessions`, 'POST', {})) as { id: string };
        const session = `${base}/sessions/${encodeURIComponent(id)}`;
        return {
          open: async (url) => (await call(`${session}/open`, 'POST', { url })) as UiObservation,
          act: async (action) => (await call(`${session}/act`, 'POST', action)) as UiObservation,
          fillSecret: async (selector, value) => { await call(`${session}/fill-secret`, 'POST', { selector, value }); },
          close: async () => { await call(session, 'DELETE'); },
        };
      },
    };
  },
} satisfies PluginDefinition<'browser-driver'>;
