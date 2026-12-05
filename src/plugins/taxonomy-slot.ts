// The taxonomy role's one slot (issue #3294, design.md "The behavior taxonomy"): the instance the plugins config names
// (absent: the built-in `default-taxonomy`), whose taxonomy is read once when it is built, and checked. One that cannot run,
// throws, does not answer in `TAXONOMY_TIMEOUT_MS`, or gives a taxonomy the checks refuse is stood in for by the default
// taxonomy, the reason kept for /api/plugins. A catalog it leaves out is kept whole (issue #3294 part 3). A caller reads only `taxonomy()`, never the plugin.
import { DEFAULT_BEHAVIOR_TAXONOMY, taxonomyProblem, withDefaultCatalogs, type BehaviorTaxonomy, type TaxonomyPlugin } from '../domain/behavior-taxonomy.ts';
import type { Detection, InstanceSpec, TaxonomyStatus } from '../domain/types.ts';
import { instantiate, type SlotDeps } from './router-slot.ts';

/** What an absent `taxonomy` section means. Never written to a fresh store's plugins config: a build before reads it. */
export const DEFAULT_TAXONOMY: InstanceSpec = { name: 'default-taxonomy', plugin: 'default-taxonomy' };

/** How long a taxonomy plugin may take to give its taxonomy. */
export const TAXONOMY_TIMEOUT_MS = 10_000;

export interface BuiltTaxonomy { spec: InstanceSpec; taxonomy: BehaviorTaxonomy; plugin: string; detection: Detection; fallback?: string }

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const fresh = (): BehaviorTaxonomy => structuredClone(DEFAULT_BEHAVIOR_TAXONOMY) as BehaviorTaxonomy;

async function read(plugin: TaxonomyPlugin, timeoutMs: number): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`gave no taxonomy in ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    timer.unref();
  });
  try {
    return await Promise.race([Promise.resolve().then(() => plugin.taxonomy()), late]);
  } finally {
    clearTimeout(timer);
  }
}

export async function buildTaxonomy(spec: InstanceSpec, deps: SlotDeps, timeoutMs = TAXONOMY_TIMEOUT_MS): Promise<BuiltTaxonomy> {
  const built = await instantiate('taxonomy', spec, deps);
  let why: string;
  if (built.ok) {
    try {
      const given = await read(built.instance, timeoutMs);
      const problem = taxonomyProblem(given);
      if (!problem) return { spec, taxonomy: withDefaultCatalogs(structuredClone(given) as BehaviorTaxonomy), plugin: built.plugin, detection: built.detection };
      why = `its taxonomy is refused: ${problem}`;
    } catch (e) {
      why = `its taxonomy cannot be read: ${message(e)}`;
    }
  } else why = built.why;
  deps.logger.warn(`hopper: taxonomy ${spec.name} (${spec.plugin}) unavailable, using default-taxonomy: ${why}`);
  return { spec, taxonomy: fresh(), plugin: DEFAULT_TAXONOMY.plugin, detection: built.detection, fallback: why };
}

export interface LiveTaxonomy {
  /** The taxonomy the hopper runs on now. */
  taxonomy(): BehaviorTaxonomy;
  /** Build the instance `spec` names, unless it is the one now. */
  follow(spec: InstanceSpec, deps: SlotDeps): Promise<void>;
  status(): TaxonomyStatus;
}

/** The live taxonomy: the default until the plugins config is read. */
export function createLiveTaxonomy(logger: SlotDeps['logger']): LiveTaxonomy {
  let current: BuiltTaxonomy = { spec: DEFAULT_TAXONOMY, taxonomy: fresh(), plugin: DEFAULT_TAXONOMY.plugin, detection: { status: 'available' } };
  let started = false;
  return {
    taxonomy: () => current.taxonomy,
    async follow(spec, deps) {
      if (started && JSON.stringify(spec) === JSON.stringify(current.spec)) return;
      started = true;
      current = await buildTaxonomy(spec, deps);
      logger.info(`hopper: taxonomy ${spec.name} (${current.plugin}${current.fallback ? ', fallback' : ''})`);
    },
    status() {
      const { spec, plugin, detection, fallback, taxonomy } = current;
      return { instance: spec, detection, active: plugin, fallback: fallback !== undefined, ...(fallback === undefined ? {} : { reason: fallback }), taxonomy };
    },
  };
}
