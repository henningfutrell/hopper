// The safe-action guard of the UI audit loop (issue #3232, design.md "UI audit loop"): deny wins, anything not allowed is
// denied, and the destructive verbs stay denied whatever the allow list says.
import { describe, expect, it } from 'vitest';
import { guardAction, HARMLESS_ACTIONS, type UiActionPolicy } from '../../src/domain/ui-audit-guard.ts';
import type { UiElement } from '../../src/domain/ui-audit-graph.ts';

const BASE = 'https://app.example.test';
const none: UiActionPolicy = { allow: [], deny: [], allowOrigins: [] };
const link = (href: string, name = 'Jobs'): UiElement => ({ selector: 'a', kind: 'link', name, href, enabled: true });
const button = (name: string, over: Partial<UiElement> = {}): UiElement => ({ selector: `button[name=${name}]`, kind: 'button', name, enabled: true, ...over });

describe('the safe-action guard', () => {
  it('follows an in-app link, and no link off the origin unless allowed', () => {
    expect(guardAction('follow', link(`${BASE}/jobs`), BASE, none)).toEqual({ allowed: true });
    expect(guardAction('follow', link('https://other.example.test/x'), BASE, none)).toMatchObject({ allowed: false, reason: 'off origin' });
    expect(guardAction('follow', link('https://other.example.test/x'), BASE, { ...none, allowOrigins: ['https://other.example.test'] })).toEqual({ allowed: true });
    expect(guardAction('follow', link('javascript:alert(1)'), BASE, none)).toMatchObject({ allowed: false });
    expect(guardAction('follow', link('mailto:a@example.test'), BASE, none)).toMatchObject({ allowed: false });
  });

  it('never takes a destructive action, whatever the allow list says', () => {
    for (const name of ['Delete job', 'Remove', 'Pay now', 'Checkout', 'Send', 'Grant access', 'Change role', 'Permissions', 'Sign out']) {
      const policy = { ...none, allow: [name.toLowerCase(), `click:${name.toLowerCase()}`] };
      expect(guardAction('click', button(name), BASE, policy), name).toMatchObject({ allowed: false });
    }
    expect(guardAction('follow', link(`${BASE}/jobs/1/delete`, 'Open'), BASE, none)).toMatchObject({ allowed: false });
    expect(guardAction('submit', { selector: 'form', kind: 'form', name: 'Filter', method: 'post', formAction: `${BASE}/api/payment`, enabled: true }, BASE, { ...none, allow: ['filter'] }))
      .toMatchObject({ allowed: false });
  });

  it('denies an unknown click or submit; allows one the allow list or the harmless defaults name', () => {
    expect(guardAction('click', button('Frobnicate'), BASE, none)).toMatchObject({ allowed: false, reason: 'not allowed' });
    expect(guardAction('click', button('Frobnicate'), BASE, { ...none, allow: ['click:frobnicate'] })).toEqual({ allowed: true });
    expect(guardAction('click', button('Frobnicate'), BASE, { ...none, allow: ['fill:frobnicate'] })).toMatchObject({ allowed: false });
    expect(guardAction('click', button('Show more'), BASE, none)).toEqual({ allowed: true });
    expect(guardAction('click', button('Logs', { role: 'tab' }), BASE, none)).toEqual({ allowed: true });
    expect(guardAction('submit', { selector: 'form', kind: 'form', name: 'Search', method: 'post', enabled: true }, BASE, none)).toMatchObject({ allowed: false });
  });

  it('fills a harmless filter, never a password, a file or an unknown field', () => {
    const input = (name: string, type = 'text'): UiElement => ({ selector: `input[name=${name}]`, kind: 'input', name, type, enabled: true });
    expect(guardAction('fill', input('Search jobs', 'search'), BASE, none)).toEqual({ allowed: true });
    expect(guardAction('fill', input('Filter'), BASE, none)).toEqual({ allowed: true });
    expect(guardAction('fill', input('Password', 'password'), BASE, { ...none, allow: ['password'] })).toMatchObject({ allowed: false });
    expect(guardAction('fill', input('Upload', 'file'), BASE, none)).toMatchObject({ allowed: false });
    expect(guardAction('fill', input('Title'), BASE, none)).toMatchObject({ allowed: false, reason: 'not allowed' });
  });

  it('takes a deny list of its own on top of the defaults', () => {
    expect(guardAction('follow', link(`${BASE}/billing`, 'Billing'), BASE, { ...none, deny: ['billing'] })).toMatchObject({ allowed: false, reason: 'deny list: billing' });
    expect(guardAction('click', button('Disabled', { enabled: false }), BASE, { ...none, allow: ['disabled'] })).toMatchObject({ allowed: false, reason: 'not enabled' });
  });

  // Issue #3294 part 3: the harmless defaults are a behavior catalog; a policy's `harmless` names the ones on.
  it('allows by default only the harmless actions the policy names; absent, all of them', () => {
    expect(HARMLESS_ACTIONS).toContain('click:show');
    expect(HARMLESS_ACTIONS).toContain('fill:search');
    const input = (name: string): UiElement => ({ selector: `input[name=${name}]`, kind: 'input', name, type: 'text', enabled: true });
    const narrow = { ...none, harmless: ['fill:search'] };
    expect(guardAction('click', button('Show details'), BASE, narrow)).toMatchObject({ allowed: false, reason: 'not allowed' });
    expect(guardAction('click', button('Logs', { role: 'tab' }), BASE, narrow)).toMatchObject({ allowed: false, reason: 'not allowed' });
    expect(guardAction('click', button('Logs', { role: 'tab' }), BASE, { ...none, harmless: ['click:tab'] })).toEqual({ allowed: true });
    expect(guardAction('fill', input('Search'), BASE, narrow)).toEqual({ allowed: true });
    expect(guardAction('fill', input('Filter'), BASE, narrow)).toMatchObject({ allowed: false });
    expect(guardAction('click', button('Show details'), BASE, { ...narrow, allow: ['click:show'] })).toEqual({ allowed: true });
    expect(guardAction('click', button('Show details'), BASE, none)).toEqual({ allowed: true });
  });
});
