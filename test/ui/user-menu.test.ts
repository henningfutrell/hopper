// @vitest-environment happy-dom
// Issue #666: on a phone the top bar had the theme switch, the user's name and role, the device link and
// Log out side by side, small and close, so a tap hit the wrong one. Now the top bar keeps the logo, the
// version badge with its channel and the connection dot, and one user menu button — the user's initials —
// opens a menu with the name and role, the theme, the device link and, last and set apart, Sign out, which
// needs a second tap. Same at every width. Issue #782: Help, for every role, opens the help pages. Rendered against the store and a fake of the daemon's HTTP. Issue #694: Report a
// bug, for an operator or admin, opens the report form.
import { createElement } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

type El = ReturnType<typeof createElement>;
const store = '../../ui/src/store/index.ts'; // browser code, type-checked by ui/tsconfig.json: imported by path
interface Store { useHopper: { setState(s: Record<string, unknown>): void } }
const offer = { local: true, none: null, password: false, origin: 'http://localhost:4790', realms: [], required: true };
const ADMIN = { id: 'bea', name: 'Bea Lind', role: 'admin', realm: 'corp', identity: 'bea' };
const UPDATE = {
  state: 'current', channel: 'beta', autoUpdate: false, whatsNew: [], restartBlockers: 0, checkedAt: '2026-10-06T10:01:00Z',
  installed: { kind: 'image', repo: 'ghcr.io/o/r', branch: 'beta', commit: 'c0ffee1'.padEnd(40, '0'), installedAt: '2026-10-06T10:00:00Z' },
};
let posts: string[] = [];
let root: Root | undefined;

async function render(user: Record<string, unknown> = ADMIN) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  posts = [];
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    if (init.method === 'POST') posts.push(String(path));
    return new Response('{}', { status: String(path) === '/ui/api/logout' ? 200 : 404, headers: { 'content-type': 'application/json' } });
  }));
  const { useHopper } = (await import(store)) as Store;
  useHopper.setState({ authed: true, conn: 'live', signIn: offer, user, update: UPDATE, health: { ok: true, version: '0.1.0', router: 'gate', fallback: false, executors: [], uptimeS: 1 } });
  const header = '../../ui/src/app/header.tsx';
  const { Header } = (await import(header)) as { Header: () => El };
  const tooltip = '../../ui/src/components/ui/tooltip.tsx';
  const { TooltipProvider } = (await import(tooltip)) as { TooltipProvider: (p: { children?: unknown }) => El };
  await act(async () => {
    root = createRoot(document.getElementById('root')!);
    root.render(createElement(TooltipProvider, null, createElement(Header)));
  });
}

/** Hidden below the `sm` breakpoint (a phone) by its own classes or an ancestor's. */
function hiddenOnPhone(el: Element | null): boolean {
  for (let e = el; e; e = e.parentElement) {
    const classes = (e.getAttribute('class') ?? '').split(/\s+/);
    if (classes.some((c) => ['hidden', 'max-sm:hidden', 'sr-only', 'max-sm:sr-only'].includes(c))) return true;
  }
  return false;
}

const trigger = () => document.querySelector<HTMLElement>('header [data-slot="user-menu-trigger"]');
const menu = () => document.querySelector<HTMLElement>('[data-slot="user-menu"]');
const items = () => [...(menu()?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
const item = (text: RegExp) => items().find((i) => text.test(i.textContent ?? ''));

async function openMenu() {
  const t = trigger();
  expect(t).not.toBeNull();
  await act(async () => { t!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await vi.waitFor(() => expect(menu()).not.toBeNull());
}
const select = async (el: HTMLElement) => { await act(async () => { el.click(); }); };

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('the top bar on a phone (issue #666)', () => {
  it('shows only the logo, the version badge with its channel, the command palette\'s button, the status button with the connection dot and the user menu button', async () => {
    await render();
    const header = document.querySelector('header')!;
    const controls = [...header.querySelectorAll<HTMLElement>('button, a')].filter((c) => !hiddenOnPhone(c));
    expect(controls.map((c) => c.getAttribute('aria-label'))).toEqual(['Version and updates: beta channel', 'Search or run a command', 'Hopper status: live', 'User menu: Bea Lind, admin']);
    expect(header.querySelector('img')).not.toBeNull();
    expect(hiddenOnPhone(header.querySelector('[data-slot="badge-channel"]'))).toBe(false);
    expect(hiddenOnPhone(header.querySelector('[data-slot="connection"]'))).toBe(false);
    expect(header.textContent).not.toContain('Bea Lind');
  });

  it('the user menu button shows the user\'s initials and is at least 44 px', async () => {
    await render();
    expect(trigger()?.textContent).toBe('BL');
    expect(trigger()?.className).toMatch(/(^|\s)size-11(\s|$)/);
  });
});

describe('the top bar\'s status popover (issue #3502)', () => {
  it('keeps the version, uptime and router mode out of the bar, and shows them in the popover', async () => {
    await render();
    const header = document.querySelector('header')!;
    expect(header.textContent).not.toContain('router');
    expect(header.textContent).not.toContain('up 1s');
    expect(header.textContent).not.toContain('c0ffee1');
    const status = header.querySelector<HTMLElement>('[data-slot="connection"]')!;
    expect(status.textContent).toContain('live');
    await act(async () => { status.click(); });
    const popover = () => document.querySelector<HTMLElement>('[data-slot="status-popover"]');
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    expect(popover()!.textContent).toContain('0.1.0 · c0ffee1');
    expect(popover()!.textContent).toContain('gate');
    expect(popover()!.querySelector('[data-slot="status-uptime"]')!.textContent).toBe('1s');
  });

  it('shows a stall of the event loop in the popover, and turns the dot to warn', async () => {
    await render();
    const { useHopper } = (await import(store)) as Store;
    await act(async () => {
      useHopper.setState({ health: { ok: true, version: '0.1.0', router: 'gate', fallback: false, executors: [], uptimeS: 1, eventLoopStall: { ms: 2500, at: '2026-10-06T10:00:00Z', during: ['GET /api/jobs'] } } });
    });
    const status = document.querySelector<HTMLElement>('header [data-slot="connection"]')!;
    expect(status.hasAttribute('data-warn')).toBe(true);
    await act(async () => { status.click(); });
    await vi.waitFor(() => expect(document.querySelector('[data-slot="status-stall"]')?.textContent).toContain('stopped answering for 2.5 s'));
  });
});

describe('the user menu (issue #666)', () => {
  it('names the user and role, then the theme, the device link, File an issue and Report a bug, with Sign out last and set apart', async () => {
    await render();
    await openMenu();
    const text = menu()!.textContent ?? '';
    expect(text).toContain('Bea Lind');
    expect(text).toContain('admin');
    const labels = items().map((i) => i.textContent?.trim());
    expect(labels[0]).toMatch(/^(Light|Dark) theme$/);
    expect(labels.slice(1)).toEqual(['Help', 'Your reports', 'Version history', 'Log in another device', 'File an issue', 'Report a bug', 'Sign out']);
    const separators = [...menu()!.querySelectorAll('[role="separator"]')];
    expect(separators.at(-1)?.nextElementSibling).toBe(item(/Sign out/));
    for (const i of items()) expect(i.className).toMatch(/(^|\s)min-h-11(\s|$)/);
  });

  it('has no device link for a user who is not admin', async () => {
    await render({ ...ADMIN, role: 'operator' });
    await openMenu();
    expect(items().map((i) => i.textContent?.trim()).slice(1)).toEqual(['Help', 'Your reports', 'Version history', 'File an issue', 'Report a bug', 'Sign out']);
    expect(items()).toHaveLength(7);
  });

  it('has no Report a bug and no File an issue for a viewer, who may send neither', async () => {
    await render({ ...ADMIN, role: 'viewer' });
    await openMenu();
    expect(items().map((i) => i.textContent?.trim()).slice(1)).toEqual(['Help', 'Your reports', 'Version history', 'Sign out']);
  });

  it('Help opens the help pages of this version, for every role (issue #782)', async () => {
    await render({ ...ADMIN, role: 'viewer' });
    await openMenu();
    const help = item(/^Help$/)!.closest('a') ?? item(/^Help$/)!.querySelector('a');
    expect(help?.getAttribute('href')).toBe('/help/');
    expect(help?.getAttribute('target')).toBe('_blank');
  });

  it('Report a bug opens the report form, which asks for its context', async () => {
    await render();
    await openMenu();
    await select(item(/Report a bug/)!);
    await vi.waitFor(() => expect(document.querySelector('[data-slot="bug-report"]')).not.toBeNull());
    await vi.waitFor(() => expect(posts).toContain('/ui/api/bug-reports/context'));
  });

  it('Sign out needs a second tap', async () => {
    await render();
    await openMenu();
    await select(item(/Sign out/)!);
    expect(posts).not.toContain('/ui/api/logout');
    expect(menu()).not.toBeNull();
    expect(item(/Tap again to sign out/)).toBeTruthy();
    await select(item(/Tap again to sign out/)!);
    await vi.waitFor(() => expect(posts).toContain('/ui/api/logout'));
  });

  it('a menu opened again asks for both taps again', async () => {
    await render();
    await openMenu();
    await select(item(/Sign out/)!);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await vi.waitFor(() => expect(menu()).toBeNull());
    await openMenu();
    expect(item(/Tap again/)).toBeUndefined();
    expect(posts).not.toContain('/ui/api/logout');
  });

  it('Escape closes it', async () => {
    await render();
    await openMenu();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await vi.waitFor(() => expect(menu()).toBeNull());
  });

  it('the theme item switches the theme and keeps the menu open', async () => {
    await render();
    await openMenu();
    const before = item(/theme/)!.textContent?.trim();
    await select(item(/theme/)!);
    const dark = document.documentElement.classList.contains('dark');
    expect(before).toBe(dark ? 'Dark theme' : 'Light theme');
    expect(item(/theme/)!.textContent?.trim()).toBe(dark ? 'Light theme' : 'Dark theme');
    expect(menu()).not.toBeNull();
  });
});
