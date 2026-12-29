// @vitest-environment happy-dom
// Settings as a long page (issue #2353, part 2): its sections' links are in groups, a tab each above the section (issue #3505),
// and a jump list names every section and opens the one picked.
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { all, boot, click, unmount } from './long-page-harness.ts';

afterEach(unmount);

const group = (id: string) => document.querySelector<HTMLElement>(`[data-settings-group="${id}"]`);
const tab = (id: string) => document.querySelector(`[data-settings-tab="${id}"]`);
const links = (id: string) => [...(group(id)?.querySelectorAll('a[href^="#settings/"]') ?? [])];

describe('Settings as a long page (issue #2353)', () => {
  it('puts every section in one group, each group a tab', async () => {
    await boot('#settings');
    const groups = all('[data-settings-group]');
    expect(groups.length).toBeGreaterThanOrEqual(4);
    const hrefs = groups.flatMap((g) => [...g.querySelectorAll('a[href^="#settings/"]')].map((a) => a.getAttribute('href')));
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(hrefs).toContain('#settings/version');
    expect(hrefs).toContain('#settings/sign-in');
    for (const g of groups) expect(tab(g.getAttribute('data-settings-group')!)).not.toBeNull();
  });

  it('shows the links of the open section\'s group only, its tab selected (issue #3505)', async () => {
    await boot('#settings/allowed-hosts');
    expect(tab('security')!.getAttribute('aria-selected')).toBe('true');
    expect(tab('system')!.getAttribute('aria-selected')).toBe('false');
    expect(group('security')!.hidden).toBe(false);
    expect(group('system')!.hidden).toBe(true);
    expect(links('security').map((a) => a.getAttribute('href'))).toContain('#settings/allowed-hosts');
  });

  it('opens the first section of a group when its tab is clicked (issue #3505)', async () => {
    await boot('#settings');
    await click(tab('github'));
    expect(window.location.hash).toBe(`#settings/${links('github')[0]!.getAttribute('href')!.slice('#settings/'.length)}`);
  });

  it('jumps to the section picked in the jump list', async () => {
    await boot('#settings');
    const jump = document.querySelector<HTMLSelectElement>('select[data-slot="settings-jump"]')!;
    const options = [...jump.options].map((o) => o.value);
    expect(options).toContain('sign-in');
    expect(options).toContain('version');
    await act(async () => { jump.value = 'sign-in'; jump.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(window.location.hash).toBe('#settings/sign-in');
  });
});
