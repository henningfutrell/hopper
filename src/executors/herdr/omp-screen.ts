// omp's terminal layout, separate from Claude Code's screen grammar. The job protocol is shared;
// native herdr agent status decides when a turn ended, never the presence of a prompt glyph alone.
import { anchorLine, inputBoxText, readProtocolLines, type TurnView } from './screen.ts';

const BAND = /^\s*[╭│ ]*(?:π\s*>|[⠁-⣿]\s*\d+[smh]\s*>)/;
const RULE = /^\s*[╭┌]?[─━]{3,}/;
const FOOT = /^\s*[╰└][─━]/;
const TIMING = /^\s*⏱\s.*(?:tok|turn|ms|\d+s)/;
const WORKING = /^\s*⎋\s+Working[.…]/;
const TOOL_STATUS = /^\s*[✓✔⏳]\s+(?:Read|Write|Edit|Bash|Search|Find|Task|Fetch|Glob|Grep)\b/;
const ECHO = /^\s*(?:❯|>|You:)\s*/;
const SETUP_TITLES = /(?:Sign in to your providers|Choose your default model|Choose glyph mode|Choose composer shape|Pick a theme|Keep omp up to date)/i;
/**
 * omp's own hints on the composer's foot line, never typed input: "⇧⇥ to change thinking effort", and, while
 * subagents run, "←← to see 2 running agents" (seen live: read as a prompt sitting unsent, jobs failed as lost sends).
 */
const COMPOSER_CHROME = /(?:⇧⇥|shift\+tab|thinking effort|to change|to send|to see \d+ running agents?|[←→]\s*to see|\balt\+a\b|ctrl\+o|to expand)/i;
/** omp's activity line above its composer while it works, e.g. "⎋ Locating source snapshot download pattern". */
const ACTIVITY = /^\s*⎋\s+\S/;
/** The status band while omp works starts with a braille spinner and elapsed time, e.g. "⠇ 1m > ◒ GPT-6.1 Sol > …". */
const BUSY_BAND = /^\s*[╭│ ]*[⠁-⣿]\s*\d+[smh]\s*>/;

/** The first-run pages only: Esc skips setup, but must never approve an unrelated tool dialog. */
export function ompSetupScreen(text: string): { ask: string; dismissible: boolean } | undefined {
  if (!/\bSetup step \d+ of \d+\b/i.test(text)) return undefined;
  return { ask: text.trim(), dismissible: SETUP_TITLES.test(text) };
}

/** The current composer, not a Markdown rule inside the answer. */
function composer(lines: string[]): { start: number; end: number; foot: boolean } | undefined {
  const foot = lines.findLastIndex((l) => FOOT.test(l));
  if (foot >= 0) {
    const band = lines.findLastIndex((l, i) => i < foot && BAND.test(l));
    const rule = lines.findLastIndex((l, i) => i < foot && RULE.test(l));
    const start = Math.max(band, rule);
    if (start >= 0) return { start, end: foot, foot: true };
  }
  // omp also offers the Claude-style composer and Pi's framed horizontal rules.
  const bottom = lines.findLastIndex((l) => RULE.test(l));
  const top = lines.findLastIndex((l, i) => i < bottom && RULE.test(l));
  if (top >= 0 && /^\s*[❯>]\s*/.test(lines[top + 1] ?? '')) return { start: top, end: bottom, foot: false };
  const band = lines.findLastIndex((l) => BAND.test(l));
  return band >= 0 ? { start: band, end: lines.length, foot: false } : undefined;
}

/** Undefined means there is no composer yet (for example, a first-run setup page). */
export function ompInputBoxText(text: string): string | undefined {
  if (ompSetupScreen(text)) return undefined;
  const lines = text.split('\n');
  const box = composer(lines);
  if (!box) return undefined;
  if (!box.foot && RULE.test(lines[box.start]!)) return inputBoxText(text);
  const typed = lines.slice(box.start + 1, box.end).map((l) => l.replace(/^\s*[│┃]?\s*[❯>]?\s*/, '').replace(/[│┃]\s*$/, '').trim()).filter(Boolean);
  if (box.foot) {
    const rest = lines[box.end]!.replace(FOOT, '').trim();
    if (rest && !COMPOSER_CHROME.test(rest)) typed.push(rest);
  }
  return typed.join('\n');
}

/** Read only this turn's output, above omp's composer and after the last echoed send anchor. */
export function readOmpTurn(text: string, anchor: string, markersAfter = 0): TurnView {
  const all = text.split('\n');
  const end = composer(all)?.start ?? all.length;
  const transcript = all.slice(0, end);
  const at = anchorLine(transcript, anchor);
  const lines = transcript.slice(at + 1).filter((l) => !BAND.test(l) && !TIMING.test(l) && !WORKING.test(l) && !TOOL_STATUS.test(l));
  // These two names occur in omp jobs too. Canonical Hopper protocol names stay unchanged.
  const protocol = lines.map((l) => {
    const bare = l.trim().replace(/^[`*]+|[`*]+$/g, '');
    if (bare === 'HOPPER_ASK') return 'HOPPER_QUESTION';
    if (bare === 'HOPPER_BLOCKED') return 'HOPPER_WAITING';
    return l;
  });
  return readProtocolLines(protocol, at >= 0, markersAfter);
}

/** An explicit user-echo layout can name the owner's answer; plain tinted omp echoes cannot. */
export function ompTypedAfterQuestion(text: string, anchor: string): string | undefined {
  const all = text.split('\n');
  const at = anchorLine(all, anchor);
  if (at < 0) return undefined;
  const end = composer(all)?.start ?? all.length;
  const typed = all.slice(at + 1, end).find((l) => ECHO.test(l));
  return typed?.replace(ECHO, '').trim() || undefined;
}

/** Subagents omp lists above its composer, e.g. " Subagents · 2 running", or its footer's "←← to see 2 running agents". */
const SUBAGENTS = [/^\s*Subagents\s*·\s*(\d+)\s+running\b/i, /to see (\d+) running agents?\b/i];

/**
 * Background work omp names: its status band ("2 background tasks"), its subagent list, or the footer hint
 * for running subagents. Not a mention in the answer.
 */
export function ompBackgroundWork(text: string): string | undefined {
  const lines = text.split('\n');
  const status = lines.findLast((l) => BAND.test(l));
  const band = status ? /\b\d+ (?:background (?:tasks?|jobs?)|running (?:tasks?|jobs?)|shells?|agents?)\b/.exec(status)?.[0] : undefined;
  if (band) return band;
  for (const re of SUBAGENTS) {
    for (const l of lines) {
      const m = re.exec(l);
      if (m && Number(m[1]) > 0) return m[1] + ' running agent' + (m[1] === '1' ? '' : 's');
    }
  }
  return undefined;
}

/**
 * omp is busy on screen: its activity line, a spinner on its status band, or running subagents. herdr can
 * report omp idle while it works (seen live), so the screen, not only herdr's status, says whether a send arrived.
 */
export function ompShowsBusy(text: string): boolean {
  if (ompSetupScreen(text)) return false;
  const lines = text.split('\n');
  if (ompBackgroundWork(text)) return true;
  const end = composer(lines)?.start ?? lines.length;
  return lines.some((l) => BUSY_BAND.test(l)) || lines.slice(Math.max(0, end - 3), end).some((l) => ACTIVITY.test(l));
}
