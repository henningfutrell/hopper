// `hopper model list|set|clear` (issue #3500): list asks the machines live; set and clear are an admin's.
import { describe, expect, it } from 'vitest';
import { modelCall, modelListing } from '../../src/cli-operator-model.ts';

describe('hopper model', () => {
  it('lists through the live asks, narrowed by harness and machine', () => {
    expect(modelCall(['list'])).toMatchObject({ role: 'viewer', path: '/api/models' });
    expect(modelCall(['list', '--harness', 'codex', '--machine', 'box'])).toMatchObject({ role: 'viewer', path: '/api/models?harness=codex&machine=box' });
  });

  it('sets and clears a default or a repository\'s model', async () => {
    const set = modelCall(['set', 'claude-code', 'claude-opus-5-5', '--repo', 'octo/shed']);
    expect(set).toMatchObject({ role: 'admin', path: '/ui/api/model-settings' });
    expect(await set.body!(async () => ({}))).toEqual({ harness: 'claude-code', model: 'claude-opus-5-5', repo: 'octo/shed' });
    expect(await modelCall(['clear', 'codex']).body!(async () => ({}))).toEqual({ harness: 'codex', model: null });
  });

  it('refuses a harness it does not know and a bad line', () => {
    expect(() => modelCall(['set', 'gemini', 'x'])).toThrow(/usage: hopper model/);
    expect(() => modelCall(['set', 'codex'])).toThrow(/usage: hopper model/);
    expect(() => modelCall(['clear', 'codex', '--machine', 'box'])).toThrow(/usage: hopper model/);
    expect(() => modelCall(['list', '--harness', 'x'])).toThrow(/usage: hopper model/);
  });

  it('prints each harness\'s choice beside what each machine said', () => {
    expect(modelListing({ settings: { codex: { default: 'gpt-6.2-sol' } }, offers: [
      { machine: 'box', harness: 'codex', offer: { models: [{ id: 'gpt-6.2-sol', name: 'GPT' }] } }, { machine: 'pi', harness: 'codex', offer: { problem: 'codex is not on its PATH' } },
    ] })).toEqual([{ harness: 'codex', chosen: { default: 'gpt-6.2-sol' }, machines: [{ machine: 'box', offered: ['gpt-6.2-sol'] }, { machine: 'pi', problem: 'codex is not on its PATH' }] }]);
  });
});
