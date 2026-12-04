// Repository memory in the UI (ui/src/model/repo-memory.ts, issue #2847), pure: the acts an entry offers, the change an
// edit sends — only what differs, an emptied area as null —, the settings a save sends, refused when a number or a
// repository name is not one the daemon takes, and the summary of the settings.
import { describe, expect, it } from 'vitest';
import { memoryActs, memoryEditPatch, memoryLayersOn, memoryOffered, memoryPromotionText, memoryJobIdentityText, memoryStores, isMemoryStore, memoryAddPlace, memoryStoreOf, memoryRetractable, memorySettingsDraft, memorySettingsOfDraft, memorySummary } from '../../ui/src/model/repo-memory.ts';
import type { MemoryEntryView } from '../../ui/src/model/wire.ts';

const DEFAULTS = { on: true, approval: true, maxBytes: 4096, expireDays: 180, promoteGrade: 80, promoteReview: true, promoteCorroborations: 0, retractOnQuarantine: true, retractOnCulprit: true, repos: {} };
const ENTRY: MemoryEntryView = {
  id: 'e1', shortId: 'e1', repo: 'acme/app', kind: 'convention', area: 'src/store', text: 'Run npm test -- <file>.', state: 'approved', confidence: 0.5, trust: 'job',
  createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z', by: 'job j1', sourceJobId: 'j1', expired: false,
};

describe('repository memory model', () => {
  it('an entry offers approve when no job is offered it for its state or age, disable while in use, enable when disabled', () => {
    expect(memoryActs({ state: 'approved', expired: false })).toEqual(['disable']);
    expect(memoryActs({ state: 'approved', expired: true })).toEqual(['approve', 'disable']);
    expect(memoryActs({ state: 'proposed', expired: false })).toEqual(['approve', 'disable']);
    expect(memoryActs({ state: 'flagged', expired: false })).toEqual(['approve', 'disable']);
    expect(memoryActs({ state: 'disabled', expired: false })).toEqual(['enable']);
    expect(memoryActs({ state: 'retracted', expired: false })).toEqual([]);
  });

  it('a job\'s entry that is not retracted yet can be retracted with its job (issue #3174)', () => {
    expect(memoryRetractable({ state: 'approved', sourceJobId: 'j1' })).toBe(true);
    expect(memoryRetractable({ state: 'retracted', sourceJobId: 'j1' })).toBe(false);
    expect(memoryRetractable({ state: 'approved' })).toBe(false);
    expect(memoryOffered({ state: 'approved', expired: false })).toBe(true);
    expect(memoryOffered({ state: 'approved', expired: true })).toBe(false);
    expect(memoryOffered({ state: 'proposed', expired: false })).toBe(false);
  });

  it('lists the repositories of the entries once each, in order', () => {
    expect(memoryStores([{ ...ENTRY, repo: 'b/x' }, ENTRY, { ...ENTRY, repo: 'b/x' }])).toEqual(['acme/app', 'b/x']);
  });

  it('an edit sends only what differs; an emptied area is null; an empty or two-line text is refused', () => {
    const d = { kind: ENTRY.kind, area: 'src/store', text: ENTRY.text };
    expect(memoryEditPatch(ENTRY, d)).toEqual({ ok: true, patch: undefined });
    expect(memoryEditPatch(ENTRY, { ...d, text: ' Run npm test. ' })).toEqual({ ok: true, patch: { text: 'Run npm test.' } });
    expect(memoryEditPatch(ENTRY, { kind: 'fix', area: ' ', text: ENTRY.text })).toEqual({ ok: true, patch: { kind: 'fix', area: null } });
    expect(memoryEditPatch({ ...ENTRY, area: undefined }, { ...d, area: 'src' })).toEqual({ ok: true, patch: { area: 'src' } });
    expect(memoryEditPatch(ENTRY, { ...d, text: '  ' })).toEqual({ ok: false, error: 'The text is empty' });
    expect(memoryEditPatch(ENTRY, { ...d, text: 'a\nb' })).toEqual({ ok: false, error: 'The text is one line' });
  });

  it('the settings a save sends, from the draft; a bad number or repository is refused', () => {
    const s = { ...DEFAULTS, repos: { 'acme/*': { approval: false } } };
    const d = memorySettingsDraft(s);
    expect(d).toEqual({ on: true, approval: true, maxBytes: '4096', expireDays: '180', promoteGrade: '80', promoteReview: true, promoteCorroborations: '0', retractOnQuarantine: true, retractOnCulprit: true, repos: [{ repo: 'acme/*', on: true, approval: false }], stores: [] });
    expect(memorySettingsOfDraft({ ...d, maxBytes: ' 2048 ' })).toEqual({ ok: true, settings: { ...DEFAULTS, maxBytes: 2048, repos: { 'acme/*': { on: true, approval: false } } } });
    expect(memorySettingsOfDraft({ ...d, maxBytes: '100' })).toEqual({ ok: false, error: 'Size cap: a whole number of bytes from 256 to 16384' });
    expect(memorySettingsOfDraft({ ...d, expireDays: '1.5' })).toEqual({ ok: false, error: 'Expiry: a whole number of days from 1 to 3650' });
    expect(memorySettingsOfDraft({ ...d, promoteGrade: '101' })).toEqual({ ok: false, error: 'Promotion grade: a whole number from 0 to 100' });
    expect(memorySettingsOfDraft({ ...d, promoteGrade: ' 90 ', promoteReview: false })).toMatchObject({ ok: true, settings: { promoteGrade: 90, promoteReview: false } });
    expect(memorySettingsOfDraft({ ...d, retractOnQuarantine: false })).toMatchObject({ ok: true, settings: { retractOnQuarantine: false } });
    expect(memorySettingsOfDraft({ ...d, retractOnCulprit: false, promoteCorroborations: ' 2 ' })).toMatchObject({ ok: true, settings: { retractOnCulprit: false, promoteCorroborations: 2 } });
    expect(memorySettingsOfDraft({ ...d, promoteCorroborations: '11' })).toEqual({ ok: false, error: 'Corroborations: a whole number from 0 to 10' });
    expect(memorySettingsOfDraft({ ...d, repos: [{ repo: 'acme', on: true, approval: true }] }).ok).toBe(false);
    expect(memorySettingsOfDraft({ ...d, repos: [...d.repos, { repo: 'ACME/*', on: false, approval: true }] })).toEqual({ ok: false, error: 'ACME/* is named twice' });
  });

  it('the private stores a save sends, and an entry\'s store (issue #3174 part 6)', () => {
    const d = memorySettingsDraft({ ...DEFAULTS, stores: { 'private:ops': { readers: ['acme/app', 'conductor:c1'] } } });
    expect(d.stores).toEqual([{ store: 'private:ops', readers: 'acme/app, conductor:c1' }]);
    expect(memorySettingsOfDraft({ ...d, stores: [{ store: ' Private:Ops ', readers: 'acme/app acme/* , conductor:c1' }] })).toMatchObject({ ok: true, settings: { stores: { 'private:ops': { readers: ['acme/app', 'acme/*', 'conductor:c1'] } } } });
    expect(memorySettingsOfDraft({ ...d, stores: [] })).toEqual({ ok: true, settings: { ...DEFAULTS } });
    expect(memorySettingsOfDraft({ ...d, stores: [{ store: 'org:acme', readers: '' }] })).toEqual({ ok: false, error: 'Write each private store as private:<name>' });
    expect(memorySettingsOfDraft({ ...d, stores: [{ store: 'private:ops', readers: 'global' }] })).toEqual({ ok: false, error: 'global is no reader: write owner/name, owner/* or conductor:<id>' });
    expect(memoryStoreOf({ store: 'org:acme' })).toBe('org:acme');
    expect(memoryStores([{ ...ENTRY, repo: undefined, store: 'global' }, ENTRY])).toEqual(['acme/app', 'global']);
    expect(['acme/app', 'org:acme', 'global', 'conductor:c1', 'private:ops'].every(isMemoryStore)).toBe(true);
    expect(isMemoryStore('team:x')).toBe(false);
    expect(memoryAddPlace(' Acme/App ')).toEqual({ repo: 'Acme/App' });
    expect(memoryAddPlace('Org:Acme')).toEqual({ store: 'org:acme' });
    expect(memoryEditPatch(ENTRY, { kind: ENTRY.kind, area: ENTRY.area ?? '', text: ENTRY.text, store: 'acme/app' })).toEqual({ ok: true, patch: undefined });
    expect(memoryEditPatch(ENTRY, { kind: ENTRY.kind, area: ENTRY.area ?? '', text: ENTRY.text, store: ' Org:Acme ' })).toEqual({ ok: true, patch: { store: 'org:acme' } });
    expect(memoryEditPatch(ENTRY, { kind: ENTRY.kind, area: ENTRY.area ?? '', text: ENTRY.text, store: 'nowhere' }).ok).toBe(false);
  });

  it('the layers a save sends: what was stored, and only the fields a person changed; a repository keeps its own layers (issue #3174 part 4)', () => {
    const base = {
      preferences: { on: false, expireDays: 180, minConfidence: 0 }, projects: { on: true, expireDays: 180, minConfidence: 0 }, daily: { on: false, expireDays: 7, minConfidence: 0 },
      facts: { on: false, expireDays: 180, minConfidence: 0.7 }, episodes: { on: false, expireDays: 180, minConfidence: 0 }, lessons: { on: true, expireDays: 180, minConfidence: 0 },
    };
    const s = { ...DEFAULTS, repos: { 'acme/*': { layers: { lessons: false } } } };
    const d = memorySettingsDraft(s, base);
    expect(d.repos).toEqual([{ repo: 'acme/*', on: true, approval: true, layers: { lessons: false } }]);
    expect(memorySettingsOfDraft(d)).toEqual({ ok: true, settings: { ...DEFAULTS, repos: { 'acme/*': { on: true, approval: true, layers: { lessons: false } } } } });
    const changed = { ...d, layers: { ...d.layers!, facts: { on: true, expireDays: '180', minConfidence: '0.8' } } };
    expect(memorySettingsOfDraft(changed, { daily: { on: true } })).toMatchObject({ ok: true, settings: { layers: { daily: { on: true }, facts: { on: true, minConfidence: 0.8 } } } });
    expect(memorySettingsOfDraft({ ...d, layers: { ...d.layers!, daily: { on: true, expireDays: '0', minConfidence: '0' } } })).toEqual({ ok: false, error: 'Daily history expiry: a whole number of days from 1 to 3650' });
    expect(memorySettingsOfDraft({ ...d, layers: { ...d.layers!, facts: { on: true, expireDays: '180', minConfidence: '1.5' } } })).toEqual({ ok: false, error: 'Facts least confidence: a number from 0 to 1' });
    expect(memoryLayersOn(base)).toEqual(['Projects', 'Lessons']);
  });

  it('the summary says what is on', () => {
    expect(memorySummary(DEFAULTS)).toBe('On: an entry a job learned waits for a person\'s approval; each job is offered at most 4096 bytes; an entry expires 180 days after its last change.');
    expect(memorySummary({ ...DEFAULTS, approval: false, repos: { 'a/b': { on: false } } })).toBe('On: an entry a job learned is staged until its job\'s grade reaches 80 or its completion review passes; each job is offered at most 4096 bytes; an entry expires 180 days after its last change; 1 repository has a setting of its own.');
    expect(memorySummary({ ...DEFAULTS, approval: false, promoteReview: false, repos: {} })).toMatch(/^On: an entry a job learned is staged until its job's grade reaches 80;/);
    expect(memorySummary({ ...DEFAULTS, retractOnQuarantine: false })).toBe('On: an entry a job learned waits for a person\'s approval; each job is offered at most 4096 bytes; an entry expires 180 days after its last change; a quarantine of a job retracts none of its entries.');
    expect(memorySummary({ ...DEFAULTS, approval: false, promoteCorroborations: 2 })).toMatch(/grade reaches 80 or its completion review passes or 2 later jobs learn it again;/);
    expect(memorySummary({ ...DEFAULTS, retractOnCulprit: false })).toMatch(/; a landing batch's culprit retracts none of its job's entries\.$/);
    expect(memorySummary({ ...DEFAULTS, on: false })).toBe('Off: jobs learn no entry and are offered none.');
  });

  it('says why a staged entry waits, and what promoted an entry (issue #3174 part 2)', () => {
    expect(memoryPromotionText({ ...ENTRY, state: 'proposed', untrustedInput: true })).toBe('Its job handled untrusted input: only a person approves it.');
    expect(memoryPromotionText({ ...ENTRY, promotion: { by: 'grade', score: 86, at: ENTRY.updatedAt } })).toBe('Promoted by its job\'s grade, 86.');
    expect(memoryPromotionText({ ...ENTRY, promotion: { by: 'completion review', at: ENTRY.updatedAt } })).toBe('Promoted by its job\'s completion review.');
    expect(memoryPromotionText({ ...ENTRY, promotion: { by: 'introspection', jobs: 2, at: ENTRY.updatedAt } })).toBe('Promoted by the introspection: 2 later jobs learned it again.');
    expect(memoryPromotionText(ENTRY)).toBeUndefined();
  });

  it('names the sign-in identity of the person whose approval started its job (issue #3174 part 8)', () => {
    expect(memoryJobIdentityText({ ...ENTRY, jobIdentity: { realm: 'corp', subject: 'pat-1' } })).toBe('Its job was approved by pat-1 (corp).');
    expect(memoryJobIdentityText(ENTRY)).toBeUndefined();
  });
});
