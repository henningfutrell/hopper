// @vitest-environment happy-dom
// Issue #3232 part 7: what the playwright browser driver reads of a page, in the page. Its controls with a selector that
// finds each one again, their kind, accessible name and what they name; no hidden control; the accessibility rules its own
// check finds broken; and an answer the hopper's bounds take.
import { afterEach, describe, expect, it } from 'vitest';
import { uiObservationProblem } from '../../src/domain/plugin-browser-drivers.ts';
import { observeDom } from '../../src/plugins/browser-driver/playwright/observe-dom.ts';

afterEach(() => {
  document.title = '';
  document.documentElement.removeAttribute('lang');
  document.body.innerHTML = '';
});

const page = (html: string, title = 'Jobs', lang = 'en'): void => {
  document.title = title;
  if (lang) document.documentElement.setAttribute('lang', lang);
  document.body.innerHTML = html;
};

describe('observeDom', () => {
  it('lists each visible control with a selector that finds it again', () => {
    page(`
      <nav><a href="/jobs">Jobs</a><a href="/settings" id="settings-link">Settings</a></nav>
      <main>
        <button>Show more</button><button disabled>Delete</button>
        <div role="tab" data-testid="tab-open">Open</div>
        <label for="q">Search</label><input id="q" type="search">
        <input type="hidden" name="csrf" value="x">
        <select aria-label="State"><option value="">Any</option><option value="open">Open</option></select>
        <form method="POST" action="/jobs/1/delete"><button type="submit">Remove</button></form>
        <a href="/secret" hidden>Hidden</a>
        <div style="display: none"><button>Gone</button></div>
      </main>`);
    const o = observeDom();
    expect(o.title).toBe('Jobs');
    const byName = Object.fromEntries(o.elements.filter((e) => e.kind !== 'form').map((e) => [e.name, e]));
    expect(Object.keys(byName).sort()).toEqual(['Delete', 'Jobs', 'Open', 'Remove', 'Search', 'Settings', 'Show more', 'State'].sort());
    expect(byName['Jobs']).toMatchObject({ kind: 'link', href: 'http://localhost:3000/jobs', enabled: true });
    expect(byName['Settings']!.selector).toBe('#settings-link');
    expect(byName['Delete']).toMatchObject({ kind: 'button', enabled: false });
    expect(byName['Open']).toMatchObject({ kind: 'button', role: 'tab', selector: '[data-testid="tab-open"]' });
    expect(byName['Search']).toMatchObject({ kind: 'input', type: 'search', selector: '#q' });
    expect(byName['State']).toMatchObject({ kind: 'select' });
    const form = o.elements.find((e) => e.kind === 'form');
    expect(form).toMatchObject({ method: 'post', formAction: 'http://localhost:3000/jobs/1/delete' });
    for (const e of o.elements) expect(document.querySelectorAll(e.selector)).toHaveLength(1);
    expect(o.elements.some((e) => e.name === 'Hidden' || e.name === 'Gone' || e.type === 'hidden')).toBe(false);
  });

  it('finds the accessibility rules its own check knows', () => {
    page('<a href="/x"></a><button></button><input type="text"><img src="/a.png"><img src="/b.png" alt="">', '', '');
    const rules = observeDom().a11y.map((a) => a.rule).sort();
    expect(rules).toEqual(['button-name', 'document-title', 'html-has-lang', 'image-alt', 'label', 'link-name']);
  });

  it('answers within the hopper\'s bounds, also for a page with more controls than it keeps', () => {
    page(Array.from({ length: 1200 }, (_, i) => `<a href="/item/${i}">Item ${i}</a>`).join(''));
    const o = observeDom();
    expect(o.elements).toHaveLength(1000);
    expect(uiObservationProblem({ url: 'http://localhost:3000/', status: 200, loadMs: 1, consoleErrors: [], failedRequests: [], ...o })).toBeUndefined();
  });
});
