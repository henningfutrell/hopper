// A double of the live model asks (issue #3500): what each machine's CLI offers, set by the test; every ask is recorded.
import type { ModelHarness, ModelOffer, ModelOffers } from '../../src/domain/model-settings.ts';

/** What the test app's machines offer unless a test says otherwise: the Claude default, and the aliases tests name. */
export const TEST_MODELS = ['claude-opus-5-5', 'opus', 'sonnet', 'haiku'];

export interface FakeModelOffers extends ModelOffers {
  asks: { machine: string; harness: ModelHarness }[];
  /** What `machine` (`*`: every machine) offers for `harness` from now on. */
  set(machine: string, harness: ModelHarness, offer: ModelOffer): void;
}

export function createFakeModelOffers(models: readonly string[] = TEST_MODELS): FakeModelOffers {
  const set = new Map<string, ModelOffer>();
  const asks: FakeModelOffers['asks'] = [];
  return {
    asks,
    set: (machine, harness, offer) => { set.set(`${machine}\0${harness}`, offer); },
    offered: async (m, harness) => {
      asks.push({ machine: m.id, harness });
      return set.get(`${m.id}\0${harness}`) ?? set.get(`*\0${harness}`) ?? { models: models.map((id) => ({ id })) };
    },
  };
}
