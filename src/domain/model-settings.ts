// The model setting (issue #3500, design.md "The model setting"): which model each harness's jobs run, a person's choice from
// the models a machine's agent CLI offers live. Only the chosen model's name is kept: a default for the harness, an override
// per repository, and a job's own model (its payload's `model`) over both. The list of models is never kept, cached, seeded or
// bundled: the hopper asks the machine each time a person picks a model, and again at each job launch. A launch whose model
// the machine no longer offers, or whose CLI cannot be asked, stops with an error that names the model and the machine.

/** The harnesses whose CLI can say its models (issue #3500): Claude Code, Codex, omp and opencode. */
export const MODEL_HARNESSES = ['claude-code', 'codex', 'omp', 'opencode'] as const;
export type ModelHarness = typeof MODEL_HARNESSES[number];

export const isModelHarness = (h: string | undefined): h is ModelHarness => (MODEL_HARNESSES as readonly string[]).includes(h ?? '');

/** One harness's choice: its default, and an override per repository (`owner/name`, lowercase). */
export interface HarnessModel { default?: string; repos?: Record<string, string> }
export type ModelSettings = Partial<Record<ModelHarness, HarnessModel>>;

/** One model a machine's CLI offered: the id the hopper passes, and the name and description the CLI gave. */
export interface OfferedModel { id: string; name?: string; description?: string }

/**
 * What a machine's CLI answered when asked for its models: `models` (an empty list is no model offered, never filled in);
 * `unlisted`, the CLI has no way to list its models (the hopper guesses none); `problem`, it could not be asked.
 */
export type ModelOffer = { models: OfferedModel[] } | { unlisted: string } | { problem: string };

/** Asks a machine's CLI, live, for the models it offers now. Never throws: a failure is a `problem`. */
export interface ModelOffers {
  offered(machine: import('./types.ts').MachineSnapshot, harness: ModelHarness, signal?: AbortSignal): Promise<ModelOffer>;
}

/** What a launch passes: a model, none (nothing chose one), or the error that stops it. */
export type LaunchModel = { model?: string } | { error: string };

/** Where a job's model comes from: its own, its repository's override, the harness's default. */
export type ModelFrom = 'job' | 'repository' | 'default';

/** The model a job of `harness` in `repo` runs; undefined when nothing chose one. */
export function chosenModel(s: ModelSettings, harness: ModelHarness, repo: string | undefined, jobModel: string | undefined): { model: string; from: ModelFrom } | undefined {
  if (jobModel) return { model: jobModel, from: 'job' };
  const h = s[harness];
  const own = repo ? h?.repos?.[repo.toLowerCase()] : undefined;
  if (own) return { model: own, from: 'repository' };
  return h?.default ? { model: h.default, from: 'default' } : undefined;
}

/** `s` with `model` set (or cleared, when undefined) for `harness`, as the default or for `repo`. */
export function withModel(s: ModelSettings, harness: ModelHarness, model: string | undefined, repo?: string): ModelSettings {
  const h: HarnessModel = { ...(s[harness]?.default ? { default: s[harness]!.default } : {}), repos: { ...(s[harness]?.repos ?? {}) } };
  if (repo) {
    if (model) h.repos![repo.toLowerCase()] = model;
    else delete h.repos![repo.toLowerCase()];
  } else if (model) h.default = model;
  else delete h.default;
  if (Object.keys(h.repos!).length === 0) delete h.repos;
  const next: ModelSettings = { ...s };
  if (h.default || h.repos) next[harness] = h;
  else delete next[harness];
  return next;
}

/** The settings as kept, with anything that is not a harness's model name left out. */
export function modelSettingsOf(raw: unknown): ModelSettings {
  const out: ModelSettings = {};
  if (typeof raw !== 'object' || raw === null) return out;
  for (const harness of MODEL_HARNESSES) {
    const h = (raw as Record<string, unknown>)[harness];
    if (typeof h !== 'object' || h === null) continue;
    const { default: d, repos } = h as { default?: unknown; repos?: unknown };
    const kept: HarnessModel = {};
    if (typeof d === 'string' && d) kept.default = d;
    if (typeof repos === 'object' && repos !== null) {
      const r = Object.fromEntries(Object.entries(repos).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== ''));
      if (Object.keys(r).length) kept.repos = r;
    }
    if (kept.default || kept.repos) out[harness] = kept;
  }
  return out;
}

/**
 * The launch's model, judged against what the machine offers now: the model, or the error that stops the launch. No
 * fallback to another model, no guessed substitute, and no falling back to the CLI's own default.
 */
export function launchModelOf(chosen: { model: string; from: ModelFrom }, harness: ModelHarness, machine: string, offer: ModelOffer): { model: string } | { error: string } {
  const which = `the ${chosen.from === 'job' ? "job's" : chosen.from === 'repository' ? "repository's" : 'default'} model ${chosen.model} of ${harness}`;
  if ('problem' in offer) return { error: `${which} could not be checked on ${machine}: its CLI could not be asked for its models (${offer.problem}); the job does not start on another model` };
  if ('unlisted' in offer) return { error: `${which} could not be checked on ${machine}: ${offer.unlisted}; the job does not start on another model` };
  if (offer.models.some((m) => m.id === chosen.model)) return { model: chosen.model };
  const said = offer.models.length ? `it offers ${offer.models.map((m) => m.id).join(', ')}` : 'it offers no model';
  return { error: `${which} is not offered on ${machine} now (${said}): choose a model it offers (Settings → Models, or hopper model set); the job does not start on another model` };
}
