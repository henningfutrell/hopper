import { describe, expect, it } from 'vitest';
import { createDispatcher, createPluginRegistry, createWorkEngine, DEFAULT_REMEMBERED_KEYS, matches, type DispatchContext, type NormalizedEvent, type SubscriptionDeclaration } from '../src/index.ts';
import { event, manifest, workItem } from './support.ts';

const none: DispatchContext = { work_item: null };

describe('subscription filters', () => {
  it('matches an event type exactly, by `*`, or by a `prefix.*` wildcard', () => {
    const e = event({ event_type: 'work_item.done' });
    expect(matches({ event_type: 'work_item.done' }, e, none)).toBe(true);
    expect(matches({ event_type: 'work_item.started' }, e, none)).toBe(false);
    expect(matches({ event_type: '*' }, e, none)).toBe(true);
    expect(matches({ event_type: 'work_item.*' }, e, none)).toBe(true);
    expect(matches({ event_type: 'link.*' }, e, none)).toBe(false);
    expect(matches({ event_type: 'work_item.*' }, event({ event_type: 'work_item' }), none)).toBe(false);
  });

  it('matches by source kind', () => {
    const d: SubscriptionDeclaration = { event_type: '*', filter: { source_kinds: ['email', 'sms'] } };
    expect(matches(d, event({ source_kind: 'sms' }), none)).toBe(true);
    expect(matches(d, event({ source_kind: 'chat' }), none)).toBe(false);
  });

  it('matches by the repository or goal of the event’s work item', () => {
    const d: SubscriptionDeclaration = { event_type: '*', filter: { repo_or_goal: ['repo:team/app', 'goal:weekly report'] } };
    const repo = workItem({ repo_or_goal: { type: 'repo', repo: 'team/app' } });
    const goal = workItem({ repo_or_goal: { type: 'goal', goal: 'weekly report' } });
    const other = workItem({ repo_or_goal: { type: 'repo', repo: 'team/other' } });
    expect(matches(d, event(), { work_item: repo })).toBe(true);
    expect(matches(d, event(), { work_item: goal })).toBe(true);
    expect(matches(d, event(), { work_item: other })).toBe(false);
    expect(matches(d, event(), none)).toBe(false);
  });

  it('matches by private tags: the work item holds one of them', () => {
    const d: SubscriptionDeclaration = { event_type: '*', filter: { private_tags: ['urgent', 'home'] } };
    expect(matches(d, event(), { work_item: workItem({ private_tags: ['home'] }) })).toBe(true);
    expect(matches(d, event(), { work_item: workItem({ private_tags: ['work'] }) })).toBe(false);
    expect(matches(d, event(), none)).toBe(false);
  });

  it('an empty or absent filter field matches every value of it', () => {
    const d: SubscriptionDeclaration = {
      event_type: '*',
      filter: { sources: [], work_item_ids: [], source_kinds: [], repo_or_goal: [], private_tags: [] },
    };
    expect(matches(d, event({ work_item_id: null }), none)).toBe(true);
    expect(matches({ event_type: '*', filter: {} }, event(), none)).toBe(true);
  });

  it('every filter field must hold', () => {
    const d: SubscriptionDeclaration = { event_type: 'work_item.*', filter: { source_kinds: ['email'], private_tags: ['home'] } };
    const ctx = { work_item: workItem({ private_tags: ['home'] }) };
    expect(matches(d, event({ source_kind: 'email' }), ctx)).toBe(true);
    expect(matches(d, event({ source_kind: 'sms' }), ctx)).toBe(false);
  });
});

function engineWith(...ids: string[]) {
  const engine = createWorkEngine();
  for (const id of ids) expect(engine.register({ manifest: manifest({ id, subscriptions: [] }) })).toEqual({ ok: true });
  return engine;
}

describe('the internal dispatcher', () => {
  it('delivers an event to every matching subscriber, and the producer names none of them', async () => {
    const engine = engineWith('a', 'b', 'c');
    const seen: string[] = [];
    engine.subscribe('a', { event_type: 'work_item.done' }, () => void seen.push('a'));
    engine.subscribe('b', { event_type: '*' }, () => void seen.push('b'));
    engine.subscribe('c', { event_type: 'work_item.started' }, () => void seen.push('c'));
    const r = await engine.submitWork({ kind: 'event', event: event() });
    expect(r).toEqual({ ok: true, work_item_id: 'wi-1', dispatch: { delivered: 2, duplicate: false, failures: [] } });
    expect(seen).toEqual(['a', 'b']);
  });

  it('ignores a second event with the same (source, source_event_key), and dispatches it again never', async () => {
    const engine = engineWith('a');
    const seen: string[] = [];
    engine.subscribe('a', { event_type: '*' }, (e) => void seen.push(e.source_event_key));
    await engine.submitWork({ kind: 'event', event: event() });
    const again = await engine.submitWork({ kind: 'event', event: event({ payload: { changed: true } }) });
    expect(again).toEqual({ ok: true, work_item_id: 'wi-1', dispatch: { delivered: 0, duplicate: true, failures: [] } });
    const otherSource = await engine.submitWork({ kind: 'event', event: event({ source: 'mailbox' }) });
    expect(otherSource.ok && otherSource.dispatch.duplicate).toBe(false);
    expect(seen).toEqual(['evt-1', 'evt-1']);
  });

  it('isolates a throwing or rejecting subscriber, and reports it', async () => {
    const engine = engineWith('thrower', 'rejecter', 'ok');
    const seen: string[] = [];
    engine.subscribe('thrower', { event_type: '*' }, () => {
      throw new Error('boom');
    });
    engine.subscribe('rejecter', { event_type: '*' }, () => Promise.reject(new Error('no way')));
    engine.subscribe('ok', { event_type: '*' }, () => void seen.push('ok'));
    const r = await engine.submitWork({ kind: 'event', event: event() });
    expect(r).toEqual({
      ok: true,
      work_item_id: 'wi-1',
      dispatch: {
        delivered: 1,
        duplicate: false,
        failures: [
          { plugin_id: 'thrower', error: 'boom' },
          { plugin_id: 'rejecter', error: 'no way' },
        ],
      },
    });
    expect(seen).toEqual(['ok']);
  });

  it('keeps each work item’s events in order, though a subscriber is slow', async () => {
    const engine = engineWith('a');
    const seen: string[] = [];
    engine.subscribe('a', { event_type: '*' }, async (e) => {
      if (e.source_event_key === 'first') await new Promise((r) => setTimeout(r, 30));
      seen.push(e.source_event_key);
    });
    await Promise.all([
      engine.submitWork({ kind: 'event', event: event({ source_event_key: 'first' }) }),
      engine.submitWork({ kind: 'event', event: event({ source_event_key: 'second' }) }),
      engine.submitWork({ kind: 'event', event: event({ source_event_key: 'other item', work_item_id: 'wi-2' }) }),
    ]);
    expect(seen).toEqual(['other item', 'first', 'second']);
  });

  it('refuses an event with no source or source_event_key', async () => {
    const engine = engineWith();
    expect(await engine.submitWork({ kind: 'event', event: event({ source_event_key: ' ' }) })).toMatchObject({ ok: false });
    expect(await engine.submitWork({ kind: 'event', event: event({ source: '' }) })).toMatchObject({ ok: false });
  });

  it('routes a submitted work item as work_item.created, then work_item.updated, with the item in its context', async () => {
    const engine = engineWith('a');
    const seen: [string, string | undefined][] = [];
    engine.subscribe('a', { event_type: 'work_item.*', filter: { private_tags: ['home'] } }, (e: NormalizedEvent, ctx) => {
      seen.push([e.event_type, ctx.work_item?.title]);
    });
    const item = workItem({ private_tags: ['home'] });
    const submit = { kind: 'work_item', source: 'notes', source_kind: 'local', source_event_key: 'note-1@1', work_item: item } as const;
    expect(await engine.submitWork(submit)).toMatchObject({ ok: true, work_item_id: 'wi-1', dispatch: { delivered: 1 } });
    await engine.submitWork({ ...submit, source_event_key: 'note-1@2', work_item: { ...item, title: 'Weekly report v2' } });
    expect(seen).toEqual([
      ['work_item.created', 'Weekly report'],
      ['work_item.updated', 'Weekly report v2'],
    ]);
    expect(engine.workItem('wi-1')?.title).toBe('Weekly report v2');
  });

  it('refuses a work item with no id or without its whole attribution', async () => {
    const engine = engineWith();
    const base = { kind: 'work_item', source: 'notes', source_kind: 'local', source_event_key: 'k' } as const;
    expect(await engine.submitWork({ ...base, work_item: workItem({ id: '' }) })).toMatchObject({ ok: false });
    expect(await engine.submitWork({ ...base, work_item: workItem({ attribution: { owner_user: '', app: 'x' } }) })).toMatchObject({ ok: false });
  });

  it('an unregistered plugin gets no more events', async () => {
    const engine = engineWith('a');
    const seen: string[] = [];
    engine.subscribe('a', { event_type: '*' }, () => void seen.push('a'));
    expect(engine.unregister('a')).toBe(true);
    const r = await engine.submitWork({ kind: 'event', event: event() });
    expect(r.ok && r.dispatch.delivered).toBe(0);
    expect(seen).toEqual([]);
  });
});

describe('the keys the dispatcher remembers (issue #3595)', () => {
  it('remembers at most its limit of keys, and forgets the oldest first', () => {
    const dispatcher = createDispatcher(createPluginRegistry(), { rememberKeys: 2 });
    const e = (key: string) => event({ source_event_key: key });
    expect([dispatcher.admit(e('a')), dispatcher.admit(e('b')), dispatcher.admit(e('a'))]).toEqual([true, true, false]);
    expect(dispatcher.admit(e('c'))).toBe(true);
    expect(dispatcher.admit(e('b'))).toBe(false);
    expect(dispatcher.admit(e('c'))).toBe(false);
    expect(dispatcher.admit(e('a'))).toBe(true);
  });

  it('remembers DEFAULT_REMEMBERED_KEYS keys when no limit is given', () => {
    expect(DEFAULT_REMEMBERED_KEYS).toBeGreaterThanOrEqual(10_000);
  });
});
