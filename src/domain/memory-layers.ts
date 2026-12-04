// Memory layers (issue #3174 part 4, design.md "Memory layers"): each kind of memory entry belongs to one layer, and each
// layer has its own setting — on or off, its own expiry, the least confidence an entry needs to be offered —, with an own
// setting per repository (`owner/name`) or owner (`owner/*`) as `repos` already has. `convention` and `fix`, the kinds of
// #2847, are the `projects` and `lessons` layers, on by default; every other layer is off until an admin turns it on. Pure.
import type { MemoryEntry, MemorySettings } from './repo-memory.ts';

/** What an entry is: its kind, which names its layer (`MEMORY_KIND_LAYERS`). */
export const MEMORY_KINDS = ['convention', 'fix', 'preference', 'daily', 'fact', 'episode'] as const;
export type MemoryKind = typeof MEMORY_KINDS[number];

/**
 * The layers. `preferences`: how the user wants the work done, written by a person only. `projects`: the repository's
 * conventions. `daily`: the state of the work day by day, which decays fast (7 days by default). `facts`: facts of the
 * repository or its domain, offered only when confident enough (0.7 by default). `episodes`: what happened in one job and
 * how it ended. `lessons`: past fixes (`fix`).
 */
export const MEMORY_LAYERS = ['preferences', 'projects', 'daily', 'facts', 'episodes', 'lessons'] as const;
export type MemoryLayer = typeof MEMORY_LAYERS[number];

export const MEMORY_KIND_LAYERS: Record<MemoryKind, MemoryLayer> = {
  convention: 'projects', fix: 'lessons', preference: 'preferences', daily: 'daily', fact: 'facts', episode: 'episodes',
};

/** The kinds a job's memory line may name: every kind but a preference, which is a person's. */
export const MEMORY_JOB_KINDS: readonly MemoryKind[] = MEMORY_KINDS.filter((k) => k !== 'preference');

/** A layer's setting as stored, every field optional. `expireDays` absent: the settings' own `expireDays`. */
export interface MemoryLayerSetting { on?: boolean; expireDays?: number; minConfidence?: number }

/** A layer as it applies to one repository. */
export interface MemoryLayerRule { on: boolean; expireDays: number; minConfidence: number }

const LAYER_DEFAULTS: Record<MemoryLayer, MemoryLayerSetting> = {
  preferences: { on: false }, projects: { on: true }, daily: { on: false, expireDays: 7 }, facts: { on: false, minConfidence: 0.7 }, episodes: { on: false }, lessons: { on: true },
};

const isMap = (raw: unknown): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null && !Array.isArray(raw);
const isLayer = (k: string): k is MemoryLayer => (MEMORY_LAYERS as readonly string[]).includes(k);

/** Why `raw` cannot be the settings' `layers`, or undefined. */
export function memoryLayersProblem(raw: unknown): string | undefined {
  if (!isMap(raw)) return 'layers is a map of layer to its setting';
  for (const [layer, s] of Object.entries(raw)) {
    if (!isLayer(layer)) return `${layer} is no memory layer: ${MEMORY_LAYERS.join(', ')}`;
    if (!isMap(s)) return `the setting of the ${layer} layer is a map`;
    const other = Object.keys(s).find((k) => k !== 'on' && k !== 'expireDays' && k !== 'minConfidence');
    if (other) return `the setting of the ${layer} layer holds only on, expireDays and minConfidence`;
    if (s.on !== undefined && typeof s.on !== 'boolean') return `on of the ${layer} layer is true or false`;
    if (s.expireDays !== undefined && !(Number.isInteger(s.expireDays) && (s.expireDays as number) >= 1 && (s.expireDays as number) <= 3650)) return `expireDays of the ${layer} layer is a whole number from 1 to 3650`;
    if (s.minConfidence !== undefined && !(typeof s.minConfidence === 'number' && s.minConfidence >= 0 && s.minConfidence <= 1)) return `minConfidence of the ${layer} layer is a number from 0 to 1`;
  }
  return undefined;
}

/** Why `raw` cannot be a repository's own `layers`, or undefined: a map of layer to on (true) or off (false). */
export function memoryRepoLayersProblem(name: string, raw: unknown): string | undefined {
  if (!isMap(raw)) return `layers of ${name} is a map of layer to true or false`;
  const bad = Object.entries(raw).find(([k, v]) => !isLayer(k) || typeof v !== 'boolean');
  return bad ? `layers of ${name} holds only layers (${MEMORY_LAYERS.join(', ')}), each true or false` : undefined;
}

/** Each layer as it applies to `repo`: its defaults, the settings' `layers`, then the owner's and the repository's own on or off. */
export function memoryLayersFor(s: MemorySettings, repo: string): Record<MemoryLayer, MemoryLayerRule> {
  const wanted = repo.toLowerCase();
  const named = (key: string) => Object.entries(s.repos).find(([n]) => n.toLowerCase() === key)?.[1]?.layers ?? {};
  const own = { ...named(`${wanted.split('/')[0]}/*`), ...named(wanted) };
  return Object.fromEntries(MEMORY_LAYERS.map((layer) => {
    const set = { ...LAYER_DEFAULTS[layer], ...(s.layers?.[layer] ?? {}) };
    return [layer, { on: own[layer] ?? set.on ?? false, expireDays: set.expireDays ?? s.expireDays, minConfidence: set.minConfidence ?? 0 }];
  })) as Record<MemoryLayer, MemoryLayerRule>;
}

/** The layer of entry `e`. */
export const memoryLayerOf = (e: Pick<MemoryEntry, 'kind'>): MemoryLayer => MEMORY_KIND_LAYERS[e.kind];

/** True when `e` was last changed more than its layer's `expireDays` before `now`. */
export const memoryLayerExpired = (e: Pick<MemoryEntry, 'kind' | 'updatedAt'>, layers: Record<MemoryLayer, MemoryLayerRule>, now: Date): boolean =>
  now.getTime() - Date.parse(e.updatedAt) > layers[memoryLayerOf(e)].expireDays * 86_400_000;

/** Whether a job may be offered `e` for its layer: the layer is on, the entry is not too old for it, and confident enough. */
export const memoryLayerOffers = (e: Pick<MemoryEntry, 'kind' | 'updatedAt' | 'confidence'>, layers: Record<MemoryLayer, MemoryLayerRule>, now: Date): boolean => {
  const rule = layers[memoryLayerOf(e)];
  return rule.on && !memoryLayerExpired(e, layers, now) && e.confidence >= rule.minConfidence;
};

/** Whether a job of a repository with `layers` learns a line of `kind`: a job's kind, of a layer that is on. */
export const memoryJobLearns = (kind: MemoryKind, layers: Record<MemoryLayer, MemoryLayerRule>): boolean =>
  MEMORY_JOB_KINDS.includes(kind) && layers[MEMORY_KIND_LAYERS[kind]].on;

const KIND_HINTS: Partial<Record<MemoryKind, string>> = {
  fact: 'a fact of the repository or its domain', episode: 'what this job did and how it ended',
  daily: 'the state of the work today, kept for a few days',
};

/** What a job is told of the kinds of line it may write besides `convention` and `fix`, '' when it may write none. */
export function memoryKindsText(layers: Record<MemoryLayer, MemoryLayerRule>): string {
  const more = MEMORY_JOB_KINDS.filter((k) => k !== 'convention' && k !== 'fix' && memoryJobLearns(k, layers));
  return more.length === 0 ? '' : `\nThis repository's memory also keeps: ${more.map((k) => `HOPPER_MEMORY ${k}: <${KIND_HINTS[k]}>`).join(', ')}. The same rules apply to them.`;
}
