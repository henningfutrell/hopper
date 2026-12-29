// The model of a job's launch (issue #3500, design.md "The model setting"): the job's own model, else its repository's
// override, else its harness's default, checked against the models the job's machine offers now, asked live. Nothing chose a
// model: the launch passes none, as before the setting. A model the machine does not offer, or a CLI that cannot be asked,
// stops the launch with an error that names the model and the machine.
import { chosenModel, isModelHarness, launchModelOf, type LaunchModel } from '../domain/model-settings.ts';
import { sourceItemOf, type Job, type MachineSnapshot } from '../domain/types.ts';
import type { EngineContext } from './context.ts';

export type { LaunchModel } from '../domain/model-settings.ts';

export async function launchModelFor(c: Pick<EngineContext, 'store' | 'modelOffers'>, j: Job, m: MachineSnapshot, harness: string | undefined, jobModel: string | undefined, signal?: AbortSignal): Promise<LaunchModel> {
  if (!c.modelOffers || !isModelHarness(harness)) return jobModel ? { model: jobModel } : {};
  const chosen = chosenModel(c.store.settings.getModelSettings(), harness, sourceItemOf(j)?.repo, jobModel);
  if (!chosen) return {};
  return launchModelOf(chosen, harness, m.id, await c.modelOffers.offered(m, harness, signal));
}
