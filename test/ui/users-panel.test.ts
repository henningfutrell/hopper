// @vitest-environment happy-dom
// Users & access → Users (issue #158): the users of this hopper, and for an admin "Add user", which shows the
// one-time login link the daemon answers, to copy and hand over. A session that is not admin neither
// lists nor adds users (GET /api/users answers an admin). An admin reads the users' work only as totals
// across all of them (issue #221).
// Rendered against a fake of the daemon's HTTP.
import { createElement } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const LINK = `http://127.0.0.1:4790/#login=${'c'.repeat(64)}`;
const TOTALS = { users: 2, jobs: { queued: 1, held: 1, claimed: 0, running: 3, waiting_answer: 2 }, questions: { open: 4 }, lanes: { busy: 3, total: 5 }, endedLastDay: { finished: 7, failed: 2, cancelled: 1, rejected: 0 }, usage: [{ unit: '%', window: 'session', used: 90, limit: 200, readings: 2 }],
  spend: { current: { month: '2026-12', tokens: 15_000, equivalentUsd: 12.345, billedUsd: 2.5, costKnown: true, jobs: 2 }, previous: { month: '2026-11', tokens: 200, equivalentUsd: 0.5, billedUsd: 0, costKnown: false, jobs: 1 } } };
let posts: unknown[] = [];
let users: { id: string; name: string; createdAt: string; email?: string }[] = [{ id: 'admin', name: 'admin', createdAt: '2026-10-05T10:00:00.000Z' }];

function fakeDaemon() {
  return vi.fn(async (input: string, init: RequestInit = {}) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (String(input) === '/api/users') return json({ users });
    if (String(input) === '/api/instance') return json(TOTALS);
    if (String(input) === '/ui/api/users') {
      const body = JSON.parse(String(init.body)) as { name: string };
      posts.push(body);
      const user = { id: body.name.toLowerCase(), name: body.name, createdAt: '2026-10-05T11:00:00.000Z' };
      users = [...users, user];
      return json({ user, links: [LINK] });
    }
    return json({ error: 'not found' }, 404);
  });
}

let root: Root | undefined;

type Row = { id: string; name: string; createdAt: string; email?: string };

async function render(role: 'admin' | 'operator', realm = 'local', instanceAdmin = role === 'admin', seed: Row[] = [{ id: 'admin', name: 'admin', createdAt: '2026-10-05T10:00:00.000Z' }]) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  posts = [];
  users = seed;
  vi.stubGlobal('fetch', fakeDaemon());
  const store = '../../ui/src/store/index.ts'; // browser code, type-checked by ui/tsconfig.json: imported by path
  const { useHopper } = (await import(store)) as { useHopper: { setState(s: Record<string, unknown>): void } };
  useHopper.setState({ authed: true, user: { id: 'admin', name: 'admin', role, instanceAdmin, realm, identity: 'login code' }, signIn: { password: true } });
  const mod = '../../ui/src/views/users.tsx';
  const { Users } = (await import(mod)) as { Users: () => ReturnType<typeof createElement> };
  await act(async () => {
    root = createRoot(document.getElementById('root')!);
    root.render(createElement(Users));
  });
}

const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-user]')].map((e) => e.dataset.user);

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('Settings: Users', () => {
  it('lists the users', async () => {
    await render('admin');
    await vi.waitFor(() => expect(rows()).toEqual(['admin']));
  });

  it('names the verified email each user is known by (issue #1380)', async () => {
    await render('admin', 'local', true, [
      { id: 'admin', name: 'admin', createdAt: '2026-10-05T10:00:00.000Z' },
      { id: 'octo', name: 'octo-user', createdAt: '2026-10-05T10:00:00.000Z', email: 'octo-user@example.com' },
    ]);
    await vi.waitFor(() => expect(rows()).toEqual(['admin', 'octo']));
    expect([...document.querySelectorAll('[data-user-email]')].map((e) => e.textContent)).toEqual(['octo-user@example.com']);
  });

  it('an admin adds a user and is shown its login link to hand over; the list follows', async () => {
    await render('admin');
    await vi.waitFor(() => expect(button('Add user')).toBeTruthy());
    await act(async () => { button('Add user')!.click(); });
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, 'Bea');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { button('Add')!.click(); });
    await vi.waitFor(() => expect(posts).toEqual([{ action: 'add', name: 'Bea' }]));
    await vi.waitFor(() => expect(document.querySelector('[data-login-link]')?.textContent).toContain(LINK));
    await vi.waitFor(() => expect(rows()).toEqual(['admin', 'bea']));
  });

  it('a session that is not admin neither lists nor adds users', async () => {
    await render('operator');
    await vi.waitFor(() => expect(document.body.textContent).toContain("Only the hopper's admins see and add users."));
    expect(rows()).toEqual([]);
    expect(button('Add user')).toBeUndefined();
  });

  it('an admin sees the totals across all users, and nothing of one user', async () => {
    await render('admin');
    const totals = () => document.querySelector<HTMLElement>('[data-instance-totals]')?.textContent ?? '';
    await vi.waitFor(() => expect(totals()).toContain('All users together'));
    expect(totals()).toMatch(/waiting\s*2/);
    expect(totals()).toMatch(/running\s*3/);
    expect(totals()).toMatch(/open questions\s*4/);
    expect(totals()).toMatch(/finished, last 24 h\s*7/);
    expect(totals()).toMatch(/failed, last 24 h\s*2/);
    expect(totals()).toMatch(/usage, session\s*45%/);
    expect(totals()).toContain('2 readings');
    // Issue #3022 part 13: the spend of all users, summed, in US dollars.
    expect(totals()).toMatch(/spend, 2026-12\s*\$12\.35/);
    expect(totals()).toContain('$2.50 billed');
    expect(totals()).toContain('15,000 tokens');
    expect(totals()).toMatch(/spend, 2026-11\s*\$0\.50/);
    expect(totals()).toContain('not every model has a price');
  });

  it('an admin of their own user who is not an instance admin (issue #240) neither lists nor adds users, nor sees the totals', async () => {
    await render('admin', 'local', false);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Only the hopper\'s admins see and add users.'));
    expect(rows()).toEqual([]);
    expect(button('Add user')).toBeUndefined();
    expect(document.querySelector('[data-instance-totals]')).toBeNull();
  });

  it('a session that is not admin sees no totals', async () => {
    await render('operator');
    await vi.waitFor(() => expect(document.body.textContent).toContain("Only the hopper's admins see and add users."));
    expect(document.querySelector('[data-instance-totals]')).toBeNull();
  });

});
