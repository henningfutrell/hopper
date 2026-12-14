// @vitest-environment happy-dom
// The webhook form's event picker, rendered (issue #3345): typing a few characters finds an event and Enter toggles it,
// a group's All selects it and Clear takes it off, a preset adds its events, and the selected events show on top.
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

type Picker = (p: { value: string[]; onChange: (v: string[]) => void; disabled: boolean }) => ReturnType<typeof createElement>;

let root: Root | undefined;
let picked: string[] = [];

async function render(initial: string[] = []) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  const mod = '../../ui/src/components/events-picker.tsx'; // browser code, type-checked by ui/tsconfig.json: imported by path
  const { EventsPicker } = (await import(mod)) as { EventsPicker: Picker };
  picked = initial;
  function Host() {
    const [value, setValue] = useState(initial);
    return createElement(EventsPicker, { value, disabled: false, onChange: (v: string[]) => { picked = v; setValue(v); } });
  }
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(Host)); });
}

const search = () => document.querySelector<HTMLInputElement>('input[aria-label="Search events"]')!;
const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((o) => o.dataset.event);
const selected = () => document.querySelector('[data-slot="events-selected"]')!.textContent;
const group = (d: string) => document.querySelector<HTMLElement>(`[data-group="${d}"]`)!;
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); };
const type = async (text: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search(), text);
    search().dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const key = async (k: string) => { await act(async () => { search().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); }); };

afterEach(() => { act(() => root?.unmount()); root = undefined; });

describe('EventsPicker', () => {
  it('starts with the groups folded: no wall of events', async () => {
    await render();
    expect(options()).toEqual([]);
    expect(group('job').textContent).toContain('0/');
  });

  it('search: a few characters find the event, the arrows move, Enter toggles it', async () => {
    await render();
    await type('escalated_to');
    expect(options()).toEqual(['question.escalated_to_human', 'proposal.escalated_to_human', 'research.escalated_to_human']);
    await key('ArrowDown');
    await key('Enter');
    expect(picked).toEqual(['proposal.escalated_to_human']);
    expect(selected()).toContain('proposal.escalated_to_human');
    expect(document.querySelector('[data-event="proposal.escalated_to_human"]')!.getAttribute('aria-selected')).toBe('true');
    await key('Enter');
    expect(picked).toEqual([]);
    await key('Escape');
    expect(search().value).toBe('');
  });

  it('a group opens, its All selects it and its Clear takes it off, with its count', async () => {
    await render(['job.failed']);
    await click(group('auth').querySelector('[aria-expanded]')!);
    expect(options().length).toBeGreaterThan(1);
    expect(options().every((t) => t!.startsWith('auth.'))).toBe(true);
    await click(group('auth').querySelector('[aria-label="Select all auth"]')!);
    expect(picked).toEqual(expect.arrayContaining(['job.failed', 'auth.pending', 'auth.failed']));
    const n = options().length;
    expect(group('auth').querySelector('[data-slot="group-count"]')!.textContent).toBe(`${n}/${n}`);
    await click(group('auth').querySelector('[aria-label="Clear auth"]')!);
    expect(picked).toEqual(['job.failed']);
  });

  it('presets add their events; Everything is "*" alone; a chip removes its event', async () => {
    await render();
    await click(document.querySelector('[data-preset="needs-a-person"]')!);
    expect(picked).toEqual(expect.arrayContaining(['question.escalated_to_human', 'auth.pending', 'job.wait_overdue']));
    await click(document.querySelector('[aria-label="Remove auth.pending"]')!);
    expect(picked).not.toContain('auth.pending');
    expect(selected()).toContain(`${picked.length} selected`);
    await click(document.querySelector('[data-preset="everything"]')!);
    expect(picked).toEqual(['*']);
    expect(selected()).toContain('every event');
  });
});
