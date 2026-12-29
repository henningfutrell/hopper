// Issue #3021 part 3: usage projects in Settings, an admin's — the draft and what a save sends. Pure.
import { describe, expect, it } from 'vitest';
import { attributionDraftOf, attributionPatch } from '../../ui/src/model/usage-attribution.ts';

describe('usage projects in Settings (issue #3021 part 3)', () => {
  const S = { projects: [{ name: 'Garden', repos: ['owner/shed'] }], labels: true };
  it('sends the projects or the labels switch when they change', () => {
    const d = attributionDraftOf(S);
    expect(attributionPatch(S, d)).toEqual({ ok: true, patch: undefined });
    expect(attributionPatch(S, { ...d, labels: false })).toEqual({ ok: true, patch: { labels: false } });
    expect(attributionPatch(S, { ...d, projects: '[]' })).toEqual({ ok: true, patch: { projects: [] } });
    expect(attributionPatch(S, { ...d, projects: 'nope' })).toEqual({ ok: false, error: 'Projects: not JSON' });
    expect(attributionPatch(S, { ...d, projects: '{}' })).toEqual({ ok: false, error: 'Projects: not a list' });
  });
});
