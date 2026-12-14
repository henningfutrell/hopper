// The event summaries the webhook form's picker shows (issue #3345): one line cut from each event's doc, written by
// `npm run schemas` to ui/src/model/event-summaries.json.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EVENT_TYPES } from '../../src/domain/types.ts';
import { renderEventSummaries, SUMMARY_MAX, summarize } from '../../src/events/summaries.ts';

describe('event summaries', () => {
  it('ui/src/model/event-summaries.json is current: run `npm run schemas` after an event doc changes', () => {
    const file = readFileSync(join(import.meta.dirname, '../../ui/src/model/event-summaries.json'), 'utf8');
    expect(file).toBe(renderEventSummaries());
  });

  it('holds one line for every event type, none empty or longer than the limit', () => {
    const all = JSON.parse(renderEventSummaries()) as Record<string, string>;
    expect(Object.keys(all).sort()).toEqual([...EVENT_TYPES].sort());
    for (const [t, line] of Object.entries(all)) {
      expect(line.length, t).toBeGreaterThan(0);
      expect(line.length, t).toBeLessThanOrEqual(SUMMARY_MAX);
      expect(line, t).not.toMatch(/#\d/);
    }
  });

  it('takes the first sentence, outside parentheses and code, without issue numbers', () => {
    expect(summarize('A job ended. `partlyDone` (issue #579): more.')).toBe('A job ended');
    expect(summarize('A human approved it (e.g. `ask_human`). More.')).toBe('A human approved it (e.g. `ask_human`)');
    expect(summarize('The user (`by: "user"`), or the assessor — issue #509, did it; more')).toBe('The user (`by: "user"`), or the assessor, did it');
    expect(summarize(`${'word '.repeat(60)}.`).endsWith('…')).toBe(true);
  });
});
