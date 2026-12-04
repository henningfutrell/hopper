// Repository memory (issue #2847, design.md "Repository memory"): what earlier jobs of a repository learned — its
// conventions and its past fixes —, kept as memory entries in the user's database and offered to the next jobs of the same
// repository. Pure: the settings record read, a job's memory lines read from its final message, which entries a job is
// offered and the text it is told. The store keeps the entries (src/store/repo-memories.ts); src/repo-memory/ learns,
// offers and edits them.
import { MEMORY_KINDS, memoryLayerOffers, memoryLayersFor, memoryLayersProblem, memoryRepoLayersProblem, type MemoryKind, type MemoryLayer, type MemoryLayerRule, type MemoryLayerSetting } from './memory-layers.ts';
import { atLeast, type TrustLevel } from './trust-stamp.ts';
import { memoryStoreOf, memoryStoresProblem, type MemoryStoreSetting } from './memory-stores.ts';

export { MEMORY_KINDS, type MemoryKind } from './memory-layers.ts';

/** The config record that holds the settings. */
export const REPO_MEMORY = 'repo-memory';

/**
 * Where an entry stands. `proposed`: a job learned it and it is staged (issue #3174): offered to no job until it is promoted. `approved`: offered to jobs.
 * `disabled`: a person took it out of use. `flagged`: a later job said it is wrong; a person approves it again or edits it.
 * `retracted` (issue #3174): a person retracted every entry its job learned; it stays only for the audit trail.
 */
export const MEMORY_STATES = ['proposed', 'approved', 'disabled', 'flagged', 'retracted'] as const;
export type MemoryState = typeof MEMORY_STATES[number];

/**
 * The trust tier of an entry (issue #3174): `person`, a person wrote it; `reviewed`, a job learned it and a person approved
 * or edited it; `job`, a job's raw output that no person approved.
 */
export const MEMORY_TRUSTS = ['person', 'reviewed', 'job'] as const;
export type MemoryTrust = typeof MEMORY_TRUSTS[number];

/** The sign-in identity of a person who acted on an entry: the realm and its stable id for them (an OIDC realm's `sub`). */
export interface MemoryIdentity { realm: string; subject: string }

/** One memory entry of one repository. */
export interface MemoryEntry {
  id: string;
  /** `owner/name`, in lowercase: the repository whose store it is in. Absent: it is in `store`. */
  repo?: string;
  /** The memory store it is in when that is no repository's (issue #3174 part 6, src/domain/memory-stores.ts): `org:<owner>`, `global`, `conductor:<id>` or `private:<name>`. */
  store?: string;
  kind: MemoryKind;
  /** The part of the repository it is about, a path (`src/store`); absent: the whole repository. */
  area?: string;
  text: string;
  state: MemoryState;
  /** 0 to 1: a person's entry 1; a job's 0.5, and 0.1 more each time a later job learns it again (at most 0.9). */
  confidence: number;
  /** The job that learned it first; absent: a person added it. */
  sourceJobId?: string;
  createdAt: string;
  /** When it was learned again, edited or approved last: an entry older than the settings' `expireDays` expires. */
  updatedAt: string;
  /** Who changed it last: a person, or `job <id>`. */
  by: string;
  /** Why a later job said it is wrong. */
  flag?: { jobId: string; reason: string; at: string };
  /** Its trust tier (issue #3174); an entry kept before it is read by `memoryTrustOf`. */
  trust: MemoryTrust;
  /** The sign-in identity of the person who acted on it last (issue #3174); absent: no person has, or none was signed in. */
  actingIdentity?: MemoryIdentity;
  /**
   * A job's entry: the sign-in identity of the person whose approval of its request card started its job (issue #3174 part 8,
   * `source.request_approved`); absent: a trusted origin started it, or the person was signed in through no realm.
   */
  jobIdentity?: MemoryIdentity;
  /** Who retracted it, with every entry of its job, and why (issue #3174). */
  retraction?: { jobId: string; by: string; at: string; reason?: string };
  /** Its job handled untrusted input (issue #3174 part 2, `memoryUntrustedJob`): only a person promotes it. */
  untrustedInput?: true;
  /** What promoted it from the staging tier with no person (issue #3174 part 2): its job's grade, its completion review, or the introspection (part 8). */
  promotion?: MemoryVetting & { at: string };
}

/**
 * A signal that vets a job's staged entries (issue #3174 part 2): its automatic grade (0 to 100), its passed completion review,
 * or the introspection (part 8): the memory's look back at a staged entry as a job learns it, which counts the later jobs of
 * the same store that learned it again on their own (`jobs`).
 */
export type MemoryVetting = { by: 'grade'; score: number } | { by: 'completion review' } | { by: 'introspection'; jobs: number };

/**
 * Whether a job handled untrusted input (issue #3174 part 2): its work came from a request card or a Signal a person
 * approved (`origin: approved`), it has no source, or its trust stamp is below `approved` (an edit, a deny or a quarantine
 * lowered it). Its entries wait for a person, and it makes no entry in use more confident.
 */
export const memoryUntrustedJob = (job: { source?: { origin?: string }; stamp?: { level: TrustLevel } }): boolean =>
  !job.source || job.source.origin === 'approved' || (job.stamp !== undefined && !atLeast(job.stamp.level, 'approved'));

/**
 * The trust tier of an entry, also of one kept before the tier (issue #3174): one with no job is a person's; one a person
 * changed last and that is approved was reviewed; else it is a job's raw output.
 */
export const memoryTrustOf = (e: Omit<MemoryEntry, 'trust'> & { trust?: MemoryTrust }): MemoryTrust =>
  e.trust ?? (e.sourceJobId === undefined ? 'person' : e.state === 'approved' && !e.by.startsWith('job ') ? 'reviewed' : 'job');

/** The store's memory entries of one user. */
export interface MemoryEntryRepository {
  /** Every entry of the memory store `store` (lowercase; a repository's store is its `owner/name`, `memoryStoreOf`), else of every store, newest change first. */
  list(store?: string): MemoryEntry[];
  get(id: string): MemoryEntry | undefined;
  put(e: MemoryEntry): void;
  /** False when there was none. */
  remove(id: string): boolean;
}

/**
 * A memory backend (issue #3174 part 3, design.md "The memory backend"): where the memory entries are kept, the one
 * instance of the `memory-backend` plugin role. Its calls are synchronous, as the database store's are: learning and
 * promotion keep their entries inside the pass's transaction. A backend kept elsewhere holds its own copy to answer from,
 * and stops its syncs at `close` (part 7), when it is swapped out or the hopper stops.
 */
export type MemoryBackend = MemoryEntryRepository & { close?(): void };

/**
 * The memory backend key (issue #3174 part 7, glossary "Memory backend key"), as Repository memory shows it: set or not, its
 * last 4 characters, who set it and when. Never the key. `problem`: why no key can be kept or opened now.
 */
export interface MemoryBackendKeyView {
  set: boolean;
  last4?: string;
  setAt?: string;
  setBy?: string;
  problem?: string;
}

/** How memory works for one repository. */
export interface MemoryRepoSetting {
  /** Jobs of the repository learn entries and are offered them. */
  on: boolean;
  /** An entry a job learned waits for a person's approval before a job is offered it. */
  approval: boolean;
}

/** The settings record `repo-memory`, every field optional; read with defaults by `memorySettingsOf`. */
export interface MemorySettings extends MemoryRepoSetting {
  /** With approval off (issue #3174 part 2): the least automatic grade of its job that promotes a staged entry. */
  promoteGrade: number;
  /** With approval off: a passed completion review of its job (it finished, and names no defect) promotes a staged entry. */
  promoteReview: boolean;
  /** With approval off (issue #3174 part 8): this many later jobs that learned a staged entry again promote it; 0: none does. */
  promoteCorroborations: number;
  /** A quarantine of a job retracts every entry it learned, and a job that ends quarantined keeps no memory line (issue #3174 part 5). */
  retractOnQuarantine: boolean;
  /** A landing batch's culprit — its job's merged pull request reverted, or a fix issue filed for it — retracts every entry its job learned (issue #3174 part 8). */
  retractOnCulprit: boolean;
  /** The most bytes of entries one job is told. */
  maxBytes: number;
  /** Days after its last change that an entry expires: no job is offered it until a person approves it again. */
  expireDays: number;
  /** Per repository (`owner/name`) or owner (`owner/*`): what differs from the fields above, and its own layers on or off (issue #3174 part 4). */
  repos: Record<string, Partial<MemoryRepoSetting> & { layers?: Partial<Record<MemoryLayer, boolean>> }>;
  /** Each memory layer's setting (issue #3174 part 4, src/domain/memory-layers.ts); absent: its defaults. */
  layers?: Partial<Record<MemoryLayer, MemoryLayerSetting>>;
  /** Each private memory store (`private:<name>`) and who reads it (issue #3174 part 6); absent: no reader. */
  stores?: Record<string, MemoryStoreSetting>;
}

export const MEMORY_DEFAULTS: MemorySettings = { on: true, approval: true, maxBytes: 4096, expireDays: 180, promoteGrade: 80, promoteReview: true, promoteCorroborations: 0, retractOnQuarantine: true, retractOnCulprit: true, repos: {} };

/** The longest entry text, and area. */
export const MEMORY_TEXT_MAX = 1000;
export const MEMORY_AREA_MAX = 200;
/** The most entries one repository keeps; a job learns no more past it. */
export const MEMORY_REPO_MAX = 200;
/** The most entries one job's final message adds or flags. */
export const MEMORY_LINES_MAX = 5;

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const NAME = /^[A-Za-z0-9_.-]+\/(?:[A-Za-z0-9_.-]+|\*)$/;
const AREA = /^[A-Za-z0-9_.@+\-/]+$/;

const isMap = (raw: unknown): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null && !Array.isArray(raw);
const isInt = (v: unknown, min: number, max: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Why `raw` cannot be the settings record, or undefined. */
export function memorySettingsProblem(raw: unknown): string | undefined {
  if (!isMap(raw)) return 'the repository memory settings are a map';
  const known = new Set(['on', 'approval', 'maxBytes', 'expireDays', 'promoteGrade', 'promoteReview', 'promoteCorroborations', 'retractOnQuarantine', 'retractOnCulprit', 'repos', 'layers', 'stores']);
  const other = Object.keys(raw).find((k) => !known.has(k));
  if (other) return `${other} is no repository memory setting: ${[...known].join(', ')}`;
  if (raw.promoteGrade !== undefined && !isInt(raw.promoteGrade, 0, 100)) return 'promoteGrade is a whole number from 0 to 100';
  if (raw.promoteCorroborations !== undefined && !isInt(raw.promoteCorroborations, 0, 10)) return 'promoteCorroborations is a whole number from 0 to 10';
  for (const k of ['on', 'approval', 'promoteReview', 'retractOnQuarantine', 'retractOnCulprit'] as const) if (raw[k] !== undefined && typeof raw[k] !== 'boolean') return `${k} is true or false`;
  if (raw.maxBytes !== undefined && !isInt(raw.maxBytes, 256, 16384)) return 'maxBytes is a whole number from 256 to 16384';
  if (raw.expireDays !== undefined && !isInt(raw.expireDays, 1, 3650)) return 'expireDays is a whole number from 1 to 3650';
  if (raw.layers !== undefined) { const layers = memoryLayersProblem(raw.layers); if (layers) return layers; }
  if (raw.stores !== undefined) { const stores = memoryStoresProblem(raw.stores); if (stores) return stores; }
  if (raw.repos === undefined) return undefined;
  if (!isMap(raw.repos)) return 'repos is a map of repository to its setting';
  if (Object.keys(raw.repos).length > 100) return 'at most 100 repositories have a setting';
  const seen = new Set<string>();
  for (const [name, s] of Object.entries(raw.repos)) {
    if (!NAME.test(name)) return `${name} is no repository: write owner/name or owner/*`;
    if (seen.has(name.toLowerCase())) return `${name} is named twice`;
    seen.add(name.toLowerCase());
    if (!isMap(s)) return `the setting of ${name} is a map`;
    const bad = Object.entries(s).find(([k, v]) => k !== 'layers' && ((k !== 'on' && k !== 'approval') || typeof v !== 'boolean'));
    if (bad) return `the setting of ${name} holds only on and approval, each true or false, and layers`;
    if (s.layers !== undefined) { const layers = memoryRepoLayersProblem(name, s.layers); if (layers) return layers; }
  }
  return undefined;
}

/** The settings with their defaults; a stored value that is not valid is read as none. */
export function memorySettingsOf(raw: unknown): MemorySettings {
  if (raw === undefined || memorySettingsProblem(raw) !== undefined) return { ...MEMORY_DEFAULTS, repos: {} };
  const r = raw as Partial<MemorySettings>;
  return { ...MEMORY_DEFAULTS, ...r, repos: { ...(r.repos ?? {}) } };
}

/** How memory works for `repo`: the user's setting, then its owner's (`owner/*`), then its own. */
export function memoryFor(s: MemorySettings, repo: string): MemoryRepoSetting {
  const wanted = repo.toLowerCase();
  const owner = `${wanted.split('/')[0]}/*`;
  const named = (key: string) => { const { on, approval } = Object.entries(s.repos).find(([n]) => n.toLowerCase() === key)?.[1] ?? {}; return { ...(on === undefined ? {} : { on }), ...(approval === undefined ? {} : { approval }) }; };
  return { on: s.on, approval: s.approval, ...named(owner), ...named(wanted) };
}

/**
 * Whether `vetting` of its job promotes staged entry `e` (issue #3174 part 2): only with its repository's memory on and its
 * approval step off, never one of untrusted input; a grade at `promoteGrade` or above, a passed review with `promoteReview`,
 * an introspection that counted `promoteCorroborations` later jobs or more (part 8; 0: never).
 */
export function memoryPromotes(e: Pick<MemoryEntry, 'repo' | 'state' | 'untrustedInput'>, s: MemorySettings, vetting: MemoryVetting): boolean {
  const setting = memoryFor(s, e.repo ?? '');
  if (e.state !== 'proposed' || e.untrustedInput || !setting.on || setting.approval) return false;
  if (vetting.by === 'introspection') return s.promoteCorroborations > 0 && vetting.jobs >= s.promoteCorroborations;
  return vetting.by === 'grade' ? vetting.score >= s.promoteGrade : s.promoteReview;
}

/** `repo` as entries keep it, or undefined when it is no `owner/name`. */
export const memoryRepoOf = (repo: string | undefined): string | undefined => (repo && REPO.test(repo) ? repo.toLowerCase() : undefined);

/** Why an entry's fields cannot be kept, or undefined. */
export function memoryEntryProblem(e: { repo?: string; kind?: string; area?: string; text?: string }): string | undefined {
  if (e.repo !== undefined && !REPO.test(e.repo)) return `${e.repo} is no repository: write owner/name`;
  if (e.kind !== undefined && !(MEMORY_KINDS as readonly string[]).includes(e.kind)) return `${e.kind} is no kind of entry: ${MEMORY_KINDS.join(', ')}`;
  if (e.area !== undefined && (e.area.length > MEMORY_AREA_MAX || !AREA.test(e.area))) return `the area is a path of at most ${MEMORY_AREA_MAX} characters`;
  if (e.text !== undefined) {
    const text = e.text.trim();
    if (text === '') return 'the text is empty';
    if (text.length > MEMORY_TEXT_MAX) return `the text holds at most ${MEMORY_TEXT_MAX} characters`;
    if (/[\r\n]/.test(text)) return 'the text is one line';
  }
  return undefined;
}

/** True when `e` was last changed more than `expireDays` before `now`. */
export const memoryExpired = (e: Pick<MemoryEntry, 'updatedAt'>, s: Pick<MemorySettings, 'expireDays'>, now: Date): boolean =>
  now.getTime() - Date.parse(e.updatedAt) > s.expireDays * 86_400_000;

/** An entry's short id, as a job is told it and names it back. */
export const memoryShortId = (id: string): string => id.replaceAll('-', '').slice(0, 8);

/** A line of a job's final message: an entry it learned, or an entry it found wrong. */
export type MemoryLine =
  | { learned: { kind: MemoryKind; area?: string; text: string } }
  | { wrong: { id: string; reason: string } };

const LEARNED = new RegExp(`^HOPPER_MEMORY (${MEMORY_KINDS.join('|')})(?: ([^\\s:]+))?:\\s*(.+)$`);
const WRONG = /^HOPPER_MEMORY_WRONG ([0-9a-f]{8}):\s*(.+)$/;
const bare = (line: string): string => line.trim().replace(/^[-*>\s`]+/, '').replace(/[`*\s]+$/, '');

/**
 * The lines of `text`, each memory line joined with the lines a terminal wrapped it into: the next lines up to a blank
 * line, a list item or another `HOPPER_` line.
 */
function unwrapped(text: string): string[] {
  const out: string[] = [];
  let open = false;
  for (const raw of text.split('\n')) {
    const line = bare(raw);
    const goesOn: boolean = open && line !== '' && !line.startsWith('HOPPER_') && !/^\s*(?:[-*>]|\d+\.)\s/.test(raw);
    if (goesOn) out[out.length - 1] += ` ${line}`;
    else out.push(line);
    open = goesOn || line.startsWith('HOPPER_MEMORY');
  }
  return out;
}

/** The memory lines of a job's final message, at most MEMORY_LINES_MAX; a line that breaks the entry rules is skipped. */
export function memoryLinesOf(text: string): MemoryLine[] {
  const lines: MemoryLine[] = [];
  for (const line of unwrapped(text)) {
    if (lines.length >= MEMORY_LINES_MAX) break;
    const w = WRONG.exec(line);
    if (w) { lines.push({ wrong: { id: w[1]!, reason: w[2]!.trim().slice(0, MEMORY_TEXT_MAX) } }); continue; }
    const l = LEARNED.exec(line);
    if (!l) continue;
    const learned = { kind: l[1] as MemoryKind, ...(l[2] ? { area: l[2].replace(/\/+$/, '') } : {}), text: l[3]!.trim() };
    if (memoryEntryProblem(learned) === undefined) lines.push({ learned });
  }
  return lines;
}

/** The same entry: one memory store, kind and area, and the same text but for case and spaces. */
export const sameMemory = (a: Pick<MemoryEntry, 'repo' | 'store' | 'kind' | 'area' | 'text'>, b: Pick<MemoryEntry, 'repo' | 'store' | 'kind' | 'area' | 'text'>): boolean =>
  memoryStoreOf(a) === memoryStoreOf(b) && a.kind === b.kind && (a.area ?? '') === (b.area ?? '') && norm(a.text) === norm(b.text);
const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

const lineOf = (e: MemoryEntry): string => `- ${memoryShortId(e.id)} (${e.kind}${e.area ? `, ${e.area}` : ''}${e.store ? `; ${e.store}` : ''}) ${e.text}`;

/**
 * The entries a job of `repo` is offered: approved, and offered by their layer (issue #3174 part 4: on for the repository,
 * not expired for it, confident enough), the most confident first, then the newest change; as many as fit in `maxBytes`.
 * `left`: the ones that did not fit. An entry of no repository's store (issue #3174 part 6) is offered by the layers of `repo`, the reader's.
 */
export function memoryOffer(entries: MemoryEntry[], s: MemorySettings, now: Date, repo = ''): { entries: MemoryEntry[]; left: number } {
  const layers = new Map<string, ReturnType<typeof memoryLayersFor>>();
  const layersOf = (repo: string) => layers.get(repo) ?? layers.set(repo, memoryLayersFor(s, repo)).get(repo)!;
  const usable = entries.filter((e) => e.state === 'approved' && memoryLayerOffers(e, layersOf(e.repo ?? repo), now))
    .sort((a, b) => b.confidence - a.confidence || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  const chosen: MemoryEntry[] = [];
  let bytes = 0;
  for (const e of usable) {
    const size = Buffer.byteLength(lineOf(e), 'utf8') + 1;
    if (bytes + size > s.maxBytes) continue;
    chosen.push(e);
    bytes += size;
  }
  return { entries: chosen, left: usable.length - chosen.length };
}

/** What a job of `repo` is told: the entries it is offered, then how it adds or flags one. */
export function memoryText(repo: string, offer: { entries: MemoryEntry[]; left: number }, approval: boolean): string {
  const head = offer.entries.length === 0
    ? `[hopper repository memory] The hopper keeps no memory entry of ${repo} for jobs yet.`
    : [
      `[hopper repository memory] What earlier jobs of ${repo} learned${approval ? ', each approved by a person' : ''}: one memory entry a line, its id first. Use the entries that fit the work; the code and the repository's own rules win over them.`,
      ...offer.entries.map(lineOf),
      ...(offer.left > 0 ? [`(${offer.left} more ${offer.left === 1 ? 'entry does' : 'entries do'} not fit.)`] : []),
    ].join('\n');
  return `${head}\nWhen this job found a convention of the repository (a build or test command, its layout, its style, a trap) or made a fix that a later job would otherwise have to find again, write it first in your final message, one line each, so that it is in the summary the hopper keeps: HOPPER_MEMORY convention: <text>, or HOPPER_MEMORY fix: <text>. For one part of the repository, put its path after the kind: HOPPER_MEMORY fix src/store: <text>. When an entry above is wrong now, write HOPPER_MEMORY_WRONG <its id>: <why>. At most ${MEMORY_LINES_MAX} lines; never a secret, a person's name or a machine detail.`;
}

/** An entry as the UI and the API show it: `expired` when no job is offered it for its age. */
export type MemoryEntryView = MemoryEntry & { shortId: string; expired: boolean };

/** GET /api/repo-memory: the entries, the settings with their defaults, each layer as it applies with no repository setting, and the settings record's `version`. */
export interface RepoMemoryView {
  entries: MemoryEntryView[];
  settings: MemorySettings;
  layers: Record<MemoryLayer, MemoryLayerRule>;
  version: string;
}
