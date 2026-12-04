// Repository memory in the UI (issue #2847), pure: the repositories the entries are of, which acts an entry offers, what an
// entry's state and trust tier say (issue #3174), why a staged entry waits and what promoted one (part 2), whether its job's entries can be retracted, the change an edit sends —
// only what differs —, and the settings a save sends, refused when a number or a repository name is not one the daemon takes;
// each memory layer's setting (issue #3174 part 4), globally and per repository; the memory store of an entry and who reads
// each private store (issue #3174 part 6).
import type { MemoryEntryView, MemoryKind, MemoryLayer, MemoryLayerRule, MemoryLayerSetting, MemorySettings, MemoryState, MemoryTrust } from './wire.ts';

export const KIND_NAMES: Record<MemoryKind, string> = { convention: 'Convention', fix: 'Past fix', preference: 'Preference', daily: 'Daily', fact: 'Fact', episode: 'Episode' };
export const LAYER_NAMES: Record<MemoryLayer, string> = { preferences: 'Preferences', projects: 'Projects', daily: 'Daily history', facts: 'Facts', episodes: 'Episodes', lessons: 'Lessons' };
export const LAYERS = Object.keys(LAYER_NAMES) as MemoryLayer[];
/** The kinds of each layer, as the daemon maps them (src/domain/memory-layers.ts). */
export const LAYER_KINDS: Record<MemoryLayer, string> = { preferences: 'preference, a person\'s only', projects: 'convention', daily: 'daily', facts: 'fact', episodes: 'episode', lessons: 'fix' };
export const STATE_NAMES: Record<MemoryState, string> = { proposed: 'Staged', approved: 'Approved', disabled: 'Disabled', flagged: 'Flagged as wrong', retracted: 'Retracted' };
export const TRUST_NAMES: Record<MemoryTrust, string> = { person: 'Written by a person', reviewed: 'Reviewed', job: 'Job output, not reviewed' };

/** Whether a person can retract every entry of the job that learned `e`: one a job learned and not retracted yet. */
export const memoryRetractable = (e: Pick<MemoryEntryView, 'state' | 'sourceJobId'>): boolean => e.sourceJobId !== undefined && e.state !== 'retracted';

/** Why a staged entry waits for a person, or what promoted it with no person (issue #3174 part 2); undefined: neither. */
export function memoryPromotionText(e: Pick<MemoryEntryView, 'state' | 'untrustedInput' | 'promotion'>): string | undefined {
  const p = e.promotion;
  if (p) return p.by === 'grade' ? `Promoted by its job's grade, ${p.score}.` : p.by === 'introspection' ? `Promoted by the introspection: ${p.jobs} later ${p.jobs === 1 ? 'job' : 'jobs'} learned it again.` : 'Promoted by its job\'s completion review.';
  if (e.state === 'proposed' && e.untrustedInput) return 'Its job handled untrusted input: only a person approves it.';
  return undefined;
}

/** Who approved the request card that started a job's entry's job (issue #3174 part 8): the subject and realm they signed in with. */
export const memoryJobIdentityText = (e: Pick<MemoryEntryView, 'jobIdentity'>): string | undefined =>
  (e.jobIdentity ? `Its job was approved by ${e.jobIdentity.subject} (${e.jobIdentity.realm}).` : undefined);

/** The memory store an entry is in (issue #3174 part 6): its repository's (`owner/name`), else its `store`. */
export const memoryStoreOf = (e: Pick<MemoryEntryView, 'repo' | 'store'>): string => e.store ?? e.repo ?? '';

/** The memory stores of the entries, in order. */
export const memoryStores = (entries: readonly MemoryEntryView[]): string[] => [...new Set(entries.map(memoryStoreOf))].sort();

export type MemoryAct = 'approve' | 'disable' | 'enable';

/**
 * The acts an entry offers besides edit and remove: approve one no job is offered for its state or age, disable one in use;
 * none for a retracted one.
 */
export function memoryActs(e: Pick<MemoryEntryView, 'state' | 'expired'>): MemoryAct[] {
  if (e.state === 'retracted') return [];
  if (e.state === 'disabled') return ['enable'];
  const acts: MemoryAct[] = [];
  if (e.state === 'proposed' || e.state === 'flagged' || e.expired) acts.push('approve');
  acts.push('disable');
  return acts;
}

/** Whether the next job of its repository is offered the entry (when it fits the size cap). */
export const memoryOffered = (e: Pick<MemoryEntryView, 'state' | 'expired'>): boolean => e.state === 'approved' && !e.expired;

/** `store` absent: the entry stays in its memory store. */
export interface MemoryEntryDraft { kind: MemoryKind; area: string; text: string; store?: string }

type MemoryPatch = { kind?: MemoryKind; area?: string | null; text?: string; store?: string };

/** The fields an edit sends: only what differs (undefined: nothing), an emptied area as null; or why it is refused. */
export function memoryEditPatch(e: MemoryEntryView, d: MemoryEntryDraft): { ok: true; patch: MemoryPatch | undefined } | { ok: false; error: string } {
  const text = d.text.trim(), area = d.area.trim(), store = d.store?.trim().toLowerCase();
  if (text === '') return { ok: false, error: 'The text is empty' };
  if (/[\r\n]/.test(text)) return { ok: false, error: 'The text is one line' };
  if (store !== undefined && !isMemoryStore(store)) return { ok: false, error: STORE_HINT };
  const patch: MemoryPatch = {};
  if (d.kind !== e.kind) patch.kind = d.kind;
  if (area !== (e.area ?? '')) patch.area = area === '' ? null : area;
  if (text !== e.text) patch.text = text;
  if (store !== undefined && store !== memoryStoreOf(e)) patch.store = store;
  return { ok: true, patch: Object.keys(patch).length ? patch : undefined };
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REPO_OR_OWNER = /^[A-Za-z0-9_.-]+\/(?:[A-Za-z0-9_.-]+|\*)$/;

/** A memory store a person adds an entry to (issue #3174 part 6): a repository's (`owner/name`), `org:<owner>`, `global`, `conductor:<id>` or `private:<name>`. */
export const isMemoryStore = (key: string): boolean => REPO.test(key.trim()) || /^(?:global|org:[A-Za-z0-9_.-]+|(?:conductor|private):[A-Za-z0-9_.-]{1,64})$/.test(key.trim());
export const STORE_HINT = 'Write the store as owner/name, org:<owner>, global, conductor:<id> or private:<name>';

/** What an add sends to place an entry in store `key`: a repository's store is its `repo`, any other its `store`. */
export const memoryAddPlace = (key: string): { repo: string } | { store: string } => (REPO.test(key.trim()) ? { repo: key.trim() } : { store: key.trim().toLowerCase() });

/** A private store's row: its name and its readers as typed, separated by commas or spaces. */
export interface MemoryStoreRow { store: string; readers: string }
const READER = /^(?:[a-z0-9_.-]+\/(?:[a-z0-9_.-]+|\*)|conductor:[a-z0-9_.-]{1,64})$/;

export interface MemoryRepoRow { repo: string; on: boolean; approval: boolean; layers?: Partial<Record<MemoryLayer, boolean>> }
/** A layer's draft: on, and its expiry and least confidence as typed. */
export interface MemoryLayerDraft { on: boolean; expireDays: string; minConfidence: string }
export interface MemorySettingsDraft {
  on: boolean; approval: boolean; maxBytes: string; expireDays: string; promoteGrade: string; promoteReview: boolean; retractOnQuarantine: boolean; repos: MemoryRepoRow[];
  /** Issue #3174 part 8: the later jobs that promote a staged entry, as typed, and whether a culprit retracts its job's entries. */
  promoteCorroborations: string; retractOnCulprit: boolean;
  /** Each private store and its readers (issue #3174 part 6). */
  stores: MemoryStoreRow[];
  /** Each layer, from the view's layers as they apply (absent: the layers are not edited); `base` is what the view said. */
  layers?: Record<MemoryLayer, MemoryLayerDraft>; base?: Record<MemoryLayer, MemoryLayerRule>;
}

export const memorySettingsDraft = (s: MemorySettings, base?: Record<MemoryLayer, MemoryLayerRule>): MemorySettingsDraft => ({
  on: s.on, approval: s.approval, maxBytes: String(s.maxBytes), expireDays: String(s.expireDays), promoteGrade: String(s.promoteGrade), promoteReview: s.promoteReview, promoteCorroborations: String(s.promoteCorroborations), retractOnQuarantine: s.retractOnQuarantine, retractOnCulprit: s.retractOnCulprit,
  repos: Object.entries(s.repos).map(([repo, r]) => ({ repo, on: r.on ?? s.on, approval: r.approval ?? s.approval, ...(r.layers && Object.keys(r.layers).length ? { layers: { ...r.layers } } : {}) })),
  stores: Object.entries(s.stores ?? {}).map(([store, r]) => ({ store, readers: r.readers.join(', ') })),
  ...(base ? { base, layers: Object.fromEntries(LAYERS.map((l) => [l, { on: base[l].on, expireDays: String(base[l].expireDays), minConfidence: String(base[l].minConfidence) }])) as Record<MemoryLayer, MemoryLayerDraft> } : {}),
});

/**
 * The settings' `layers` a save sends: what was stored (`stored`), with each field a person changed from `base`; or why
 * the draft is refused. Undefined: none stored and none changed.
 */
function layersOfDraft(d: MemorySettingsDraft, stored: MemorySettings['layers']): { ok: true; layers: MemorySettings['layers'] } | { ok: false; error: string } {
  if (!d.layers || !d.base) return { ok: true, layers: stored };
  const out: Partial<Record<MemoryLayer, MemoryLayerSetting>> = {};
  for (const l of LAYERS) {
    const draft = d.layers[l], base = d.base[l];
    const expireDays = whole(draft.expireDays, 1, 3650);
    if (expireDays === undefined) return { ok: false, error: `${LAYER_NAMES[l]} expiry: a whole number of days from 1 to 3650` };
    const minConfidence = Number(draft.minConfidence.trim());
    if (draft.minConfidence.trim() === '' || !(minConfidence >= 0 && minConfidence <= 1)) return { ok: false, error: `${LAYER_NAMES[l]} least confidence: a number from 0 to 1` };
    const set: MemoryLayerSetting = { ...(stored?.[l] ?? {}) };
    if (draft.on !== base.on) set.on = draft.on;
    if (expireDays !== base.expireDays) set.expireDays = expireDays;
    if (minConfidence !== base.minConfidence) set.minConfidence = minConfidence;
    if (Object.keys(set).length) out[l] = set;
  }
  return { ok: true, layers: Object.keys(out).length ? out : undefined };
}

const whole = (raw: string, min: number, max: number): number | undefined => {
  const n = Number(raw.trim());
  return raw.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : undefined;
};

/** The settings a save sends, or why the draft is refused. */
export function memorySettingsOfDraft(d: MemorySettingsDraft, stored?: MemorySettings['layers']): { ok: true; settings: MemorySettings } | { ok: false; error: string } {
  const maxBytes = whole(d.maxBytes, 256, 16384);
  if (maxBytes === undefined) return { ok: false, error: 'Size cap: a whole number of bytes from 256 to 16384' };
  const expireDays = whole(d.expireDays, 1, 3650);
  if (expireDays === undefined) return { ok: false, error: 'Expiry: a whole number of days from 1 to 3650' };
  const promoteGrade = whole(d.promoteGrade, 0, 100);
  if (promoteGrade === undefined) return { ok: false, error: 'Promotion grade: a whole number from 0 to 100' };
  const promoteCorroborations = whole(d.promoteCorroborations, 0, 10);
  if (promoteCorroborations === undefined) return { ok: false, error: 'Corroborations: a whole number from 0 to 10' };
  const repos: MemorySettings['repos'] = {};
  for (const r of d.repos) {
    const name = r.repo.trim();
    if (!REPO_OR_OWNER.test(name)) return { ok: false, error: 'Write each repository as owner/name, or owner/* for all of that owner\'s' };
    if (Object.keys(repos).some((k) => k.toLowerCase() === name.toLowerCase())) return { ok: false, error: `${name} is named twice` };
    repos[name] = { on: r.on, approval: r.approval, ...(r.layers && Object.keys(r.layers).length ? { layers: r.layers } : {}) };
  }
  const stores: NonNullable<MemorySettings['stores']> = {};
  for (const r of d.stores) {
    const name = r.store.trim().toLowerCase();
    if (!/^private:[a-z0-9_.-]{1,64}$/.test(name)) return { ok: false, error: 'Write each private store as private:<name>' };
    if (stores[name]) return { ok: false, error: `${name} is named twice` };
    const readers = r.readers.split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter((x) => x !== '');
    const bad = readers.find((x) => !READER.test(x));
    if (bad !== undefined) return { ok: false, error: `${bad} is no reader: write owner/name, owner/* or conductor:<id>` };
    stores[name] = { readers };
  }
  const layers = layersOfDraft(d, stored);
  if (!layers.ok) return layers;
  return { ok: true, settings: { on: d.on, approval: d.approval, maxBytes, expireDays, promoteGrade, promoteReview: d.promoteReview, promoteCorroborations, retractOnQuarantine: d.retractOnQuarantine, retractOnCulprit: d.retractOnCulprit, repos, ...(layers.layers ? { layers: layers.layers } : {}), ...(d.stores.length ? { stores } : {}) } };
}

/** The layers on as they apply with no repository setting, by name, for the summary. */
export const memoryLayersOn = (base: Record<MemoryLayer, MemoryLayerRule>): string[] => LAYERS.filter((l) => base[l].on).map((l) => LAYER_NAMES[l]);

/** What is on now, in one sentence. */
export function memorySummary(s: MemorySettings): string {
  const other = Object.keys(s.repos).length;
  const rest = other ? `; ${other} ${other === 1 ? 'repository has' : 'repositories have'} a setting of its own` : '';
  if (!s.on) return `Off: jobs learn no entry and are offered none${rest}.`;
  const later = s.promoteCorroborations > 0 ? ` or ${s.promoteCorroborations} later ${s.promoteCorroborations === 1 ? 'job learns' : 'jobs learn'} it again` : '';
  const vetted = `an entry a job learned is staged until its job's grade reaches ${s.promoteGrade}${s.promoteReview ? ' or its completion review passes' : ''}${later}`;
  const quarantine = (s.retractOnQuarantine ? '' : '; a quarantine of a job retracts none of its entries') + (s.retractOnCulprit ? '' : '; a landing batch\'s culprit retracts none of its job\'s entries');
  const stores = Object.keys(s.stores ?? {}).length;
  const own = stores ? `; ${stores} private ${stores === 1 ? 'store has' : 'stores have'} readers` : '';
  return `On: ${s.approval ? 'an entry a job learned waits for a person\'s approval' : vetted}; each job is offered at most ${s.maxBytes} bytes; an entry expires ${s.expireDays} days after its last change${quarantine}${rest}${own}.`;
}
