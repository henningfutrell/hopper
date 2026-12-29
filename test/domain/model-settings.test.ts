// The model setting (issue #3500): a job's own model, then its repository's, then its harness's default; a launch passes the
// model only when the machine offers it now, else it stops with an error that names the model and the machine.
import { describe, expect, it } from 'vitest';
import { chosenModel, launchModelOf, modelSettingsOf, withModel } from '../../src/domain/model-settings.ts';

describe('the chosen model', () => {
  const s = { 'claude-code': { default: 'claude-opus-5-5', repos: { 'octo/shed': 'sonnet' } } };
  it('is the job\'s own, then its repository\'s in any case, then the default', () => {
    expect(chosenModel(s, 'claude-code', 'octo/shed', 'haiku')).toEqual({ model: 'haiku', from: 'job' });
    expect(chosenModel(s, 'claude-code', 'Octo/Shed', undefined)).toEqual({ model: 'sonnet', from: 'repository' });
    expect(chosenModel(s, 'claude-code', 'octo/other', undefined)).toEqual({ model: 'claude-opus-5-5', from: 'default' });
    expect(chosenModel(s, 'codex', 'octo/shed', undefined)).toBeUndefined();
  });

  it('is set and cleared as the default or for one repository', () => {
    const a = withModel({}, 'codex', 'gpt-6.2-sol');
    expect(a).toEqual({ codex: { default: 'gpt-6.2-sol' } });
    const b = withModel(a, 'codex', 'gpt-5.5', 'Octo/Shed');
    expect(b).toEqual({ codex: { default: 'gpt-6.2-sol', repos: { 'octo/shed': 'gpt-5.5' } } });
    expect(withModel(withModel(b, 'codex', undefined, 'octo/shed'), 'codex', undefined)).toEqual({});
  });

  it('keeps only harnesses and model names when read', () => {
    expect(modelSettingsOf({ 'claude-code': { default: 'opus', repos: { 'a/b': 'sonnet', 'c/d': 3 } }, gemini: { default: 'x' }, omp: { default: '' } }))
      .toEqual({ 'claude-code': { default: 'opus', repos: { 'a/b': 'sonnet' } } });
    expect(modelSettingsOf(null)).toEqual({});
  });
});

describe('the launch model', () => {
  const chosen = { model: 'claude-opus-5-5', from: 'default' as const };
  it('is the chosen model while the machine offers it', () => {
    expect(launchModelOf(chosen, 'claude-code', 'box', { models: [{ id: 'opus' }, { id: 'claude-opus-5-5' }] })).toEqual({ model: 'claude-opus-5-5' });
  });

  it('is an error that names the model and the machine, never another model', () => {
    const off = launchModelOf(chosen, 'claude-code', 'box', { models: [{ id: 'opus' }] });
    expect(off).toEqual({ error: expect.stringContaining('the default model claude-opus-5-5 of claude-code is not offered on box now (it offers opus)') });
    expect(launchModelOf(chosen, 'omp', 'box', { models: [] })).toEqual({ error: expect.stringContaining('it offers no model') });
    expect(launchModelOf(chosen, 'claude-code', 'box', { problem: 'it did not answer within 30 s' })).toEqual({ error: expect.stringContaining('could not be checked on box: its CLI could not be asked for its models (it did not answer within 30 s)') });
    expect(launchModelOf({ model: 'x', from: 'job' }, 'claude-code', 'box', { unlisted: 'this Claude Code answers no model list' })).toEqual({ error: expect.stringContaining("the job's model x of claude-code could not be checked on box: this Claude Code answers no model list") });
  });
});
