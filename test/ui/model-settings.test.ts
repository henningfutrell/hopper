// Settings → Models (issue #3500): the models to pick from are only what the machines answered when asked.
import { describe, expect, it } from 'vitest';
import { offeredIds, offerLine } from '../../ui/src/model/model-settings.ts';

describe('the model setting view', () => {
  const offers = [
    { machine: 'box', harness: 'claude-code', offer: { models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5' }, { id: 'opus', name: 'Opus 5.6' }] } },
    { machine: 'pi', harness: 'claude-code', offer: { models: [{ id: 'opus' }, { id: 'sonnet', name: 'sonnet' }] } },
    { machine: 'mini', harness: 'claude-code', offer: { problem: 'claude is not on its PATH' } },
  ];

  it('picks from every model a machine offered, each once', () => {
    expect(offeredIds(offers)).toEqual(['claude-opus-5-5', 'opus', 'sonnet']);
    expect(offeredIds([])).toEqual([]);
  });

  it('says what each machine offered, or why it could not say', () => {
    expect(offers.map(offerLine)).toEqual(['box offers claude-opus-5-5 (Opus 5.5), opus (Opus 5.6)', 'pi offers opus, sonnet', 'mini: could not be asked: claude is not on its PATH']);
    expect(offerLine({ machine: 'box', harness: 'omp', offer: { models: [] } })).toBe('box offers no model');
  });
});
