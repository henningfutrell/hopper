// Issue #3231 part 3: the browser-driver role's checks. An endpoint is a browser server's URL, in a box or on Kubernetes; a
// driver's answer is a UI observation within the bounds the audit slice report keeps.
import { describe, expect, it } from 'vitest';
import { endpointProblem, uiObservationProblem } from '../../src/domain/plugin-browser-drivers.ts';
import type { UiObservation } from '../../src/domain/ui-audit-graph.ts';

const page: UiObservation = {
  url: 'https://app.example.com/jobs', status: 200, title: 'Jobs', loadMs: 120,
  elements: [{ selector: 'a#new', kind: 'link', name: 'New', href: '/jobs/new', enabled: true }],
  consoleErrors: [], failedRequests: [], overflowX: false, a11y: [],
};

describe('a browser driver\'s observation', () => {
  it('is kept when it is a UI observation within bounds', () => {
    expect(uiObservationProblem(page)).toBeUndefined();
  });

  it('is refused when it is no observation, has a field of the wrong type, or more controls than a page may hold', () => {
    expect(uiObservationProblem(undefined)).toMatch(/no UI observation/);
    expect(uiObservationProblem({ ...page, status: '200' })).toMatch(/status/);
    expect(uiObservationProblem({ ...page, body: '<html>' })).toMatch(/body/);
    const many = Array.from({ length: 1001 }, (_, i) => ({ selector: `#b${i}`, kind: 'button', name: 'b', enabled: true }));
    expect(uiObservationProblem({ ...page, elements: many })).toMatch(/elements/);
  });
});

describe('a browser server endpoint', () => {
  it('is a ws, wss, http or https URL with no user or password', () => {
    for (const e of ['ws://box-1:3000/playwright', 'wss://browser.example.com/session', 'http://selenium:4444/wd/hub', 'https://cdp.example.com']) {
      expect(endpointProblem(e)).toBeUndefined();
    }
  });

  it('is refused when it is no URL, of another scheme, carries a user or password, or is too long', () => {
    expect(endpointProblem('box-1:3000')).toMatch(/URL/);
    expect(endpointProblem('file:///home/me/.config/chromium')).toMatch(/ws, wss, http or https/);
    expect(endpointProblem('ws://user:secret@box-1:3000')).toMatch(/user or password/);
    expect(endpointProblem(`ws://box/${'x'.repeat(600)}`)).toMatch(/at most 500/);
  });
});
