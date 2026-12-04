// Repository memory in the UI (issue #2847), pure: the repositories the entries are of, which acts an entry offers, what an
// entry's state and trust tier say (issue #3174), why a staged entry waits and what promoted one (part 2), whether its job's entries can be retracted, the change an edit sends —
// only what differs —, and the settings a save sends, refused when a number or a repository name is not one the daemon takes;
// each memory layer's setting (issue #3174 part 4), globally and per repository.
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
  if (e.promotion) return e.promotion.by === 'grade' ? `Promoted by its job's grade, ${e.promotion.score}.` : 'Promoted by its job\'s completion review.';
  if (e.state === 'proposed' && e.untrustedInput) return 'Its job handled untrusted input: only a person approves it.';
  return undefined;
}

/** The repositories of the entries, in order. */
export const memoryRepos = (entries: readonly MemoryEntryView[]): string[] => [...new Set(entries.map((e) => e.repo))].sort();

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

export interface MemoryEntryDraft { kind: MemoryKind; area: string; text: string }

/** The fields an edit sends: only what differs (undefined: nothing), an emptied area as null; or why it is refused. */
export function memoryEditPatch(e: MemoryEntryView, d: MemoryEntryDraft): { ok: true; patch: { kind?: MemoryKind; area?: string | null; text?: string } | undefined } | { ok: false; error: string } {
  const text = d.text.trim(), area = d.area.trim();
  if (text === '') return { ok: false, error: 'The text is empty' };
  if (/[\r\n]/.test(text)) return { ok: false, error: 'The text is one line' };
  const patch: { kind?: MemoryKind; area?: string | null; text?: string } = {};
  if (d.kind !== e.kind) patch.kind = d.kind;
  if (area !== (e.area ?? '')) patch.area = area === '' ? null : area;
  if (text !== e.text) patch.text = text;
  return { ok: true, patch: Object.keys(patch).length ? patch : undefined };
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REPO_OR_OWNER = /^[A-Za-z0-9_.-]+\/(?:[A-Za-z0-9_.-]+|\*)$/;

/** A repository a person adds an entry to: `owner/name`. */
export const isMemoryRepo = (repo: string): boolean => REPO.test(repo.trim());

export interface MemoryRepoRow { repo: string; on: boolean; approval: boolean; layers?: Partial<Record<MemoryLayer, boolean>> }
/** A layer's draft: on, and its expiry and least confidence as typed. */
export interface MemoryLayerDraft { on: boolean; expireDays: string; minConfidence: string }
export interface MemorySettingsDraft {
  on: boolean; approval: boolean; maxBytes: string; expireDays: string; promoteGrade: string; promoteReview: boolean; retractOnQuarantine: boolean; repos: MemoryRepoRow[];
  /** Each layer, from the view's layers as they apply (absent: the layers are not edited); `base` is what the view said. */
  layers?: Record<MemoryLayer, MemoryLayerDraft>; base?: Record<MemoryLayer, MemoryLayerRule>;
}

export const memorySettingsDraft = (s: MemorySettings, base?: Record<MemoryLayer, MemoryLayerRule>): MemorySettingsDraft => ({
  on: s.on, approval: s.approval, maxBytes: String(s.maxBytes), expireDays: String(s.expireDays), promoteGrade: String(s.promoteGrade), promoteReview: s.promoteReview, retractOnQuarantine: s.retractOnQuarantine,
  repos: Object.entries(s.repos).map(([repo, r]) => ({ repo, on: r.on ?? s.on, approval: r.approval ?? s.approval, ...(r.layers && Object.keys(r.layers).length ? { layers: { ...r.layers } } : {}) })),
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
  const repos: MemorySettings['repos'] = {};
  for (const r of d.repos) {
    const name = r.repo.trim();
    if (!REPO_OR_OWNER.test(name)) return { ok: false, error: 'Write each repository as owner/name, or owner/* for all of that owner\'s' };
    if (Object.keys(repos).some((k) => k.toLowerCase() === name.toLowerCase())) return { ok: false, error: `${name} is named twice` };
    repos[name] = { on: r.on, approval: r.approval, ...(r.layers && Object.keys(r.layers).length ? { layers: r.layers } : {}) };
  }
  const layers = layersOfDraft(d, stored);
  if (!layers.ok) return layers;
  return { ok: true, settings: { on: d.on, approval: d.approval, maxBytes, expireDays, promoteGrade, promoteReview: d.promoteReview, retractOnQuarantine: d.retractOnQuarantine, repos, ...(layers.layers ? { layers: layers.layers } : {}) } };
}

/** The layers on as they apply with no repository setting, by name, for the summary. */
export const memoryLayersOn = (base: Record<MemoryLayer, MemoryLayerRule>): string[] => LAYERS.filter((l) => base[l].on).map((l) => LAYER_NAMES[l]);

/** What is on now, in one sentence. */
export function memorySummary(s: MemorySettings): string {
  const other = Object.keys(s.repos).length;
  const rest = other ? `; ${other} ${other === 1 ? 'repository has' : 'repositories have'} a setting of its own` : '';
  if (!s.on) return `Off: jobs learn no entry and are offered none${rest}.`;
  const vetted = `an entry a job learned is staged until its job's grade reaches ${s.promoteGrade}${s.promoteReview ? ' or its completion review passes' : ''}`;
  const quarantine = s.retractOnQuarantine ? '' : '; a quarantine of a job retracts none of its entries';
  return `On: ${s.approval ? 'an entry a job learned waits for a person\'s approval' : vetted}; each job is offered at most ${s.maxBytes} bytes; an entry expires ${s.expireDays} days after its last change${quarantine}${rest}.`;
}
