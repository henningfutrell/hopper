// @vitest-environment happy-dom
// Issue #167: the top bar always says who you are — the signed-in user and role. Logged out there is
// no top bar (issue #213): the page reads no work and offers only the ways to sign in.
// Rendered against a fake of the daemon's HTTP.
import { createElement } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

type El = ReturnType<typeof createElement>;
const offer = (required: boolean) => ({ local: true, none: null, password: false, origin: 'http://localhost:4790', realms: [], required });
let reads: string[] = [];

function fakeDaemon(session: unknown) {
  return vi.fn(async (input: string) => {
    reads.push(String(input));
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (String(input) === '/ui/api/session') return json(session);
    return json({ error: 'not found' }, 404);
  });
}

const store = '../../ui/src/store/index.ts'; // browser code, type-checked by ui/tsconfig.json: imported by path
interface Store { useHopper: { setState(s: Record<string, unknown>): void }; load(): Promise<boolean> }
let root: Root | undefined;

async function render(mod: string, name: string, state: Record<string, unknown>) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  vi.stubGlobal('fetch', fakeDaemon({ authenticated: false, signIn: offer(false) }));
  const { useHopper } = (await import(store)) as Store;
  useHopper.setState(state);
  const view = (await import(mod)) as Record<string, () => El>;
  const tooltip = '../../ui/src/components/ui/tooltip.tsx';
  const { TooltipProvider } = (await import(tooltip)) as { TooltipProvider: (p: { children?: unknown }) => El };
  await act(async () => {
    root = createRoot(document.getElementById('root')!);
    root.render(createElement(TooltipProvider, null, createElement(view[name]!)));
  });
}

const who = () => document.querySelector<HTMLElement>('[data-slot="user-menu-trigger"]');

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  reads = [];
  vi.unstubAllGlobals();
});

describe('the top bar says who you are', () => {
  it('signed in: the user menu button names the user and role, at every width (its menu shows them, issue #666)', async () => {
    await render('../../ui/src/app/header.tsx', 'Header', {
      authed: true, signIn: offer(true), user: { id: 'bea', name: 'Bea', role: 'operator', realm: 'corp', identity: 'bea' },
    });
    expect(who()?.getAttribute('aria-label')).toBe('User menu: Bea, operator');
    expect(who()?.textContent).toBe('B');
    expect(who()?.className).not.toMatch(/(^|\s)(max-sm:)?hidden(\s|$)/);
  });
});

describe('sign in first', () => {
  it('a logged-out page reads no user\'s work', async () => {
    vi.stubGlobal('fetch', fakeDaemon({ authenticated: false, viewing: { id: 'admin', name: 'admin' }, signIn: offer(true) }));
    const { load } = (await import(store)) as Store;
    expect(await load()).toBe(false);
    expect(reads).toEqual(['/ui/api/session']);
  });

  it('the landing page offers the ways to sign in — no username and password form — and shows no work', async () => {
    await render('../../ui/src/app/landing.tsx', 'Landing', { authed: false, user: null, signIn: offer(true) });
    expect(document.querySelector('[data-slot="landing"]')).not.toBeNull();
    expect(document.querySelector('input[aria-label="Email or username"]')).toBeNull();
  });

  it('signed out, the page names no open-ui.sh and asks for no login code (issue #247)', async () => {
    const github = { name: 'github', label: 'GitHub', type: 'github' };
    for (const signIn of [offer(true), { ...offer(true), realms: [github] }]) {
      await render('../../ui/src/app/landing.tsx', 'Landing', { authed: false, user: null, signIn });
      const text = document.body.textContent ?? '';
      expect(text).not.toMatch(/open-ui|login code/i);
      expect(document.querySelector('input[aria-label="Login code"]')).toBeNull();
      await act(async () => root?.unmount());
    }
    expect(document.body.textContent).toBe('');
  });

  it('signed out with GitHub on: Sign in with GitHub', async () => {
    const github = { name: 'github', label: 'GitHub', type: 'github' };
    await render('../../ui/src/app/landing.tsx', 'Landing', { authed: false, user: null, signIn: { ...offer(true), realms: [github] } });
    expect(document.body.textContent).toContain('Sign in with GitHub');
  });

  it('signed out with no sign-in set up: the page says so, without operator commands', async () => {
    await render('../../ui/src/app/landing.tsx', 'Landing', { authed: false, user: null, signIn: offer(true) });
    const text = document.body.textContent ?? '';
    expect(text).toContain('Sign-in with GitHub is not set up on this hopper yet');
    expect(text).not.toMatch(/hopper config|bash /);
  });
});

describe('the top bar has no router mode (issues #211, #3502)', () => {
  it('signed in as an admin: the router\'s name, and no shadow or active switch', async () => {
    await render('../../ui/src/app/header.tsx', 'Header', {
      authed: true, signIn: offer(true), user: { id: 'owner', name: 'Owner', role: 'admin', realm: 'corp', identity: 'owner' },
      health: { ok: true, version: '0', router: 'gate-router', fallback: false, executors: [], uptimeS: 1 },
    });
    // The router's name moved into the status popover (issue #3502): the connection dot opens it.
    expect(document.querySelector('header')!.textContent).not.toContain('gate-router');
    await act(async () => { document.querySelector<HTMLElement>('header [data-slot="connection"]')!.click(); });
    await vi.waitFor(() => expect(document.querySelector('[data-slot="status-popover"]')).not.toBeNull());
    const text = document.body.textContent ?? '';
    expect(text).toContain('gate-router');
    expect(text).not.toMatch(/shadow|active/);
    expect(document.body.innerHTML).not.toMatch(/router mode/i);
  });
});
