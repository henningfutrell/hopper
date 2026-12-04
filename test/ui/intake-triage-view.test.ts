// @vitest-environment happy-dom
// Issue #3176 part 21: the read-only triage of a source's request cards in Intake. Triage asks the tool-less step for the
// cards with no triage of their text as it is now; the view lists the ranked answers, the most urgent first, a failed step
// last with Try again. No card leaves its group: each request still waits for Approve or Decline.
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DETAIL, SOURCES, boot, button, click, daemon, group, posts, row, streamed, unmount, url, view } from './intake-view-harness.ts';

afterEach(unmount);

const triage = () => view()!.querySelector<HTMLElement>('[data-intake-triage="github-account"]');
const entry = (n: number, hash: string, more: Record<string, unknown>) => ({
  source: 'github-account', key: url(n), hash, title: `Request ${n}`, at: '2026-12-04T10:00:00.000Z', ...more,
});
// The harness's request cards: #9 (hash of 9s) and #10 (hash of 1s).
const RANKED = { queued: 0, entries: [
  entry(9, '9'.repeat(64), { summary: 'Reports an outage of the login page.', flags: ['a link to an outside site'], rank: 'critical', reason: 'People cannot sign in now.' }),
  entry(10, '1'.repeat(64), { error: 'the step timed out' }),
] };

describe('Intake: the triage of request cards (issue #3176 part 21)', () => {
  it('asks the step for every request card, then lists the answers ranked, and the cards still wait for approval', async () => {
    await boot('#intake');
    daemon.answer = () => ({ queued: [url(9), url(10)], skipped: {} });
    await vi.waitFor(() => expect(triage()).not.toBeNull());
    expect(triage()!.textContent).toContain('starts no job and approves nothing');
    daemon.triage = RANKED;
    await click(button(triage()!, 'Triage 2 requests'));
    expect(posts.at(-1)).toEqual({ path: '/ui/api/triage', body: { source: 'github-account' } });
    await vi.waitFor(() => expect(triage()!.querySelectorAll('[data-triage-entry]').length).toBe(2));
    const [first, last] = [...triage()!.querySelectorAll<HTMLElement>('[data-triage-entry]')];
    expect(first!.dataset.triageRank).toBe('critical');
    expect(first!.textContent).toContain('Critical');
    expect(first!.querySelector('[data-triage-summary]')!.textContent).toBe('Reports an outage of the login page.');
    expect(first!.querySelector('[data-triage-reason]')!.textContent).toBe('Why critical: People cannot sign in now.');
    expect(first!.querySelector('[data-triage-flags]')!.textContent).toContain('a link to an outside site');
    expect(last!.dataset.triageRank).toBe('failed');
    expect(last!.querySelector('[data-triage-error]')!.textContent).toBe('The step failed: the step timed out');
    expect(row(group(view()!, 'request'), url(9))).not.toBeNull();
    expect(row(group(view()!, 'request'), url(10))).not.toBeNull();
  });

  it('offers Triage for the cards not triaged yet, and Try again asks for the failed card alone', async () => {
    daemon.triage = RANKED;
    await boot('#intake');
    await vi.waitFor(() => expect(triage()!.querySelectorAll('[data-triage-entry]').length).toBe(2));
    expect(button(triage()!, 'Triage 1 request')).not.toBeUndefined();
    daemon.answer = () => ({ queued: [url(10)], skipped: {} });
    await click(button(triage()!.querySelector(`[data-triage-entry="${url(10)}"]`)!, 'Try again'));
    expect(posts.at(-1)).toEqual({ path: '/ui/api/triage', body: { source: 'github-account', keys: [url(10)] } });
  });

  it('says how many cards wait for the step, and offers no ask meanwhile', async () => {
    daemon.triage = { entries: [], queued: 2 };
    await boot('#intake');
    await vi.waitFor(() => expect(triage()!.querySelector('[data-triage-queued]')?.textContent).toBe('2 waiting for the step'));
    expect(button(triage()!, 'Triage 2 requests')).toBeUndefined();
  });

  it('shows no triage for a source with no request card', async () => {
    await boot('#intake');
    const none = { ...SOURCES[0], detail: { ...DETAIL, intake: DETAIL.intake.filter((x) => x.action !== 'approve') } };
    await act(async () => { streamed.get('source.updated')!({ data: JSON.stringify(none) }); });
    await vi.waitFor(() => expect(view()!.querySelector('[data-intake-group="request"]')).toBeNull());
    expect(triage()).toBeNull();
  });
});
