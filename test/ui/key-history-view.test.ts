// @vitest-environment happy-dom
// Issue #3407: a key's history in the UI (ui/src/views/key-history.tsx), against a fake of GET /api/api-tokens/:id/usage. It
// names the key — its kind, label, when it was made, when and from where it was last used —, lists each entry newest first
// with what it did, its target, its result and where it came from, marks a refused one, applies the filters as the query,
// and loads older pages after the cursor.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const T = '2026-12-14T10:00:00.000Z';
const credential = { id: '0123456789abcdef', kind: 'grant', userId: 'u1', label: 'Grok Bot', holder: 'grok-bot', live: true, createdAt: T, lastUsedAt: T, lastUsedFrom: '10.0.0.2' };
const entry = (id: string, o: Record<string, unknown>) => ({ id, at: T, userId: 'u1', credential: { tokenId: 'aaaaaaaaaaaaaaaa', grantId: credential.id }, kind: 'request', outcome: 'allowed', from: '10.0.0.2', ...o });
const PAGE1 = { credential, uses: [entry('e3', { method: 'POST', path: '/ui/api/jobs/j1', action: 'approve', target: 'id=j1', status: 403, outcome: 'refused', reason: 'not a box token' }), entry('e2', { method: 'GET', path: '/api/queue', status: 200 })], next: 'c|e2' };
const PAGE2 = { credential, uses: [entry('e1', { kind: 'lifecycle', action: 'api_grant.minted' })] };

let gets: string[] = [];
let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; gets = []; vi.unstubAllGlobals(); });

async function render(): Promise<void> {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = String(input);
    gets.push(url);
    const body = url.includes('cursor=') ? PAGE2 : PAGE1;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  document.body.innerHTML = '<div id="root"></div>';
  const view = '../../ui/src/views/key-history.tsx'; // browser code, type-checked by ui/tsconfig.json: imported by path
  const { KeyHistory } = (await import(view)) as { KeyHistory: (p: { id: string }) => ReturnType<typeof createElement> };
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(KeyHistory, { id: credential.id })); });
}
const button = (name: RegExp) => [...document.querySelectorAll('button')].find((b) => name.test(b.textContent ?? ''));

describe('the key history view', () => {
  it('names the key and lists its entries, a refused one marked; filters and older pages are asked for', async () => {
    await render();
    const summary = document.querySelector('[data-slot="key-history-summary"]')!.textContent!;
    expect(summary).toMatch(/^Grant 0123456789abcdef \(Grok Bot\) · made .+ · last used .+ from 10\.0\.0\.2$/);
    const rows = [...document.querySelectorAll('[data-slot="key-history"] tbody tr')];
    expect(rows.map((r) => r.getAttribute('data-outcome'))).toEqual(['refused', 'allowed']);
    expect(rows[0]!.textContent).toContain('POST /ui/api/jobs/j1 (approve)');
    expect(rows[0]!.textContent).toContain('id=j1');
    expect(rows[0]!.textContent).toContain('403 refused · not a box token');
    expect(gets[0]).toBe('/api/api-tokens/0123456789abcdef/usage');

    await act(async () => { button(/^Older$/)!.click(); });
    expect(gets.at(-1)).toBe('/api/api-tokens/0123456789abcdef/usage?cursor=c%7Ce2');
    expect(document.querySelectorAll('[data-slot="key-history"] tbody tr')).toHaveLength(3);
    expect(document.body.textContent).toContain('grant minted');

    const result = document.querySelector('select[name="result"]') as HTMLSelectElement;
    await act(async () => { result.value = 'refused'; result.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { button(/^Apply$/)!.click(); });
    expect(gets.at(-1)).toBe('/api/api-tokens/0123456789abcdef/usage?result=refused');
  });
});
