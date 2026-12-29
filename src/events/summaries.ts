// One line for each event type, cut from its doc (EVENT_DOCS), for the webhook form's event picker (issue #3345):
// the first sentence, without issue numbers, at most SUMMARY_MAX characters. `npm run schemas` writes them to
// ui/src/model/event-summaries.json, which the UI reads (it imports nothing of src/ at runtime); a test checks the file.
import { EVENT_TYPES } from '../domain/types.ts';
import { EVENT_DOCS } from './docs.ts';

export const SUMMARY_MAX = 140;

/** The first sentence of a doc, with "(issue #N…)" asides and bare issue numbers taken out, cut to SUMMARY_MAX. */
export function summarize(doc: string): string {
  const plain = doc
    .replace(/\s*\((?:issues? |parts? |phase |slice )[^()]*(?:\([^()]*\)[^()]*)*\)/g, '')
    .replace(/\s*(?:—\s*|,\s*)?issues? #\d+(?:,? (?:and )?#\d+)*(?: parts? \d+(?:,? (?:and )?\d+)*)?/g, '')
    .replace(/\s*—\s*(?=[,.;:)]|$)/g, '')
    .replace(/\s*—\s*/g, ', ') // the UI shows no em-dash (issue #3502)
    .replace(/\s+/g, ' ').trim();
  let line = plain.slice(0, sentenceEnd(plain)).trim();
  if (line.length > SUMMARY_MAX) line = `${line.slice(0, SUMMARY_MAX - 1).replace(/\s+\S*$/, '')}…`;
  return line;
}

/** Where the first sentence ends: the first ".", ":" or ";" before a space, outside parentheses and code spans. */
function sentenceEnd(text: string): number {
  let depth = 0;
  let code = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '`') code = !code;
    else if (code) continue;
    else if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && '.:;'.includes(c) && (i + 1 === text.length || /\s/.test(text[i + 1]!))) return i;
  }
  return text.length;
}

/** The JSON file's text: every event type, in EVENT_TYPES order, to its summary. */
export function renderEventSummaries(): string {
  const out: Record<string, string> = {};
  for (const t of EVENT_TYPES) out[t] = summarize(EVENT_DOCS[t]);
  return `${JSON.stringify(out, null, 1)}\n`;
}
