// The agent routes as Settings edits them (issue #3329): a row's draft from its entry, the body a save sends, and why a draft
// cannot be saved. Pure.
import { describe, expect, it } from 'vitest';
import { agentRouteSave, draftOf, isOpen, modelLabel, type AgentRouteEntry } from '../../ui/src/model/agent-routes.ts';

const CLAUDE = { harness: 'claude-code', provider: 'anthropic' };
const tldr: AgentRouteEntry = { caller: 'tldr', tier: 'cheap', agent: { ...CLAUDE, model: 'haiku' }, source: 'default' };

describe('an agent route row', () => {
  it('starts from its entry, and saves only a change', () => {
    expect(draftOf(tldr)).toEqual({ model: 'haiku', effort: '', fallbackModel: '', fallbackEffort: '' });
    expect(agentRouteSave(tldr, draftOf(tldr))).toEqual({ ok: true });
    expect(agentRouteSave(tldr, { model: ' sonnet ', effort: 'low', fallbackModel: 'haiku', fallbackEffort: '' })).toEqual({
      ok: true, body: { caller: 'tldr', tier: 'cheap', agent: { ...CLAUDE, model: 'sonnet', effort: 'low' }, fallback: { ...CLAUDE, model: 'haiku' } },
    });
    expect(agentRouteSave(tldr, { model: '', effort: '', fallbackModel: '', fallbackEffort: '' })).toEqual({ ok: true, body: { caller: 'tldr', tier: 'cheap', agent: CLAUDE, fallback: null } });
  });

  it('refuses a bad model, a bad effort, and a fallback effort with no fallback model', () => {
    expect(agentRouteSave(tldr, { model: 'a b', effort: '', fallbackModel: '', fallbackEffort: '' })).toEqual({ ok: false, error: 'a b is not a model name.' });
    expect(agentRouteSave(tldr, { model: 'haiku', effort: 'huge', fallbackModel: '', fallbackEffort: '' })).toEqual({ ok: false, error: 'huge is not an effort.' });
    expect(agentRouteSave(tldr, { model: 'haiku', effort: '', fallbackModel: '', fallbackEffort: 'low' })).toEqual({ ok: false, error: 'Name a fallback model for a fallback effort.' });
  });

  it('says the model a call takes when the route names none', () => {
    expect(modelLabel(tldr, { cheap: 'haiku' })).toBe('haiku');
    expect(modelLabel({ ...tldr, agent: CLAUDE }, { cheap: 'haiku' })).toBe("the caller's own, else haiku");
    // Issue #3329 part 3: a run's caller is open, its job's routing picks the model.
    expect(modelLabel({ ...tldr, caller: 'room-watcher', tier: 'strong', agent: CLAUDE }, { strong: 'sonnet' }, true)).toBe("the caller's own, else the job's routing");
  });

  it('a caller is open by its own entry, else its kind\'s', () => {
    const callers = [{ caller: 'conductor:*', tiers: ['strong'], what: 'turns', open: true }, { caller: 'tldr', tiers: ['cheap'], what: 'TL;DR' }];
    expect(isOpen(callers, 'conductor:c1')).toBe(true);
    expect(isOpen(callers, 'tldr')).toBe(false);
    expect(isOpen(callers, 'plugin:x')).toBe(false);
  });
});
