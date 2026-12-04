// UI findings as issues (issue #3232 part 4, design.md "UI audit loop"): a `ui-audit` job source lists the UI findings'
// Signals (`uiFindingSignalOf`) in Intake as request cards. A person's Approve writes the finding as one issue on the
// source's repository, through the user's own connected account — the hopper label, assigned to that account, so the
// account's job source takes it as any other issue —, once: an issue, open or closed, whose body carries the finding's
// marker is the finding's, and no second is filed. The issue body is the finding's text and a System line only (#475).
// Pure: the marker, the request card, the issue text, and the port the source files through.
import { createHash } from 'node:crypto';
import { requestHash, type IntakeRequest } from './intake-origin.ts';
import type { IntakeOutcome } from './intake.ts';
import type { IntakeSignal } from './signals.ts';

/** The plugin, and the kind of each of its sources. The Signals of UI findings carry the same `sourceType`. */
export const UI_AUDIT = 'ui-audit';

/** Every finding key starts so (`ui-audit:<target>:<check>:<state>:<hash>`). */
export const UI_FINDING_PREFIX = `${UI_AUDIT}:`;

/** The target a finding key names, or undefined for a key that is no finding's. */
export function targetOfFinding(key: string): string | undefined {
  if (!key.startsWith(UI_FINDING_PREFIX)) return undefined;
  const target = key.slice(UI_FINDING_PREFIX.length).split(':')[0];
  return target ? target : undefined;
}

/** The finding's id in an issue: 16 hex characters of the SHA-256 of its key, so the key itself (its routes) is not written twice. */
export const findingMarkerId = (key: string): string => createHash('sha256').update(key).digest('hex').slice(0, 16);

/** The line of an issue body that says which finding it is. Search finds the id; the whole line proves it. */
export const findingMarkerLine = (key: string): string => `<!-- hopper-ui-finding ${findingMarkerId(key)} -->`;

/** Whether `body` holds the marker line of the finding `key` as a line of its own. */
export const holdsFinding = (body: string, key: string): boolean => {
  const line = findingMarkerLine(key);
  return body.split('\n').some((l) => l.trim() === line);
};

/** A finding's request card: its title and text, hashed as Approve names them. */
export function findingRequest(s: IntakeSignal): IntakeRequest {
  const text = { title: s.summary, body: s.payload.text ?? '' };
  return { hash: requestHash(text), ...text, author: s.provenance.author, actors: [], why: ['a UI finding of the UI audit loop: approve it to write it as an issue'] };
}

/** What Intake shows of a finding: a request card while pending, declined when declined. An approved one is written: not shown. */
export function findingOutcome(s: IntakeSignal, repo: string): IntakeOutcome | undefined {
  const base = { key: s.key, title: s.summary, repo };
  if (s.trust === 'pending') return { ...base, reason: 'a UI finding: a person approves it before it is written as an issue', action: 'approve', group: 'request', request: findingRequest(s) };
  if (s.trust === 'declined') return { ...base, reason: 'declined by a person', group: 'declined' };
  return undefined;
}

/** The longest issue title GitHub takes is 256 characters. */
const TITLE_MAX = 256;

/**
 * The issue an approved finding is: the title and text a person approved, then a System line — the UI audit target's name
 * only, no URL, host or machine detail (#475) —, a fixed note that names no person, and the marker line.
 */
export function findingIssue(s: IntakeSignal, text: { title: string; body: string }, target: string): { title: string; body: string } {
  return {
    title: text.title.slice(0, TITLE_MAX),
    body: [
      '### Finding', '', text.body.trim() || text.title, '',
      '### System', '', `UI audit target: ${target}`, '',
      '---', 'The hopper\'s UI audit loop found this. It was approved in Intake before it was written here.', findingMarkerLine(s.key),
    ].join('\n'),
  };
}

/** What a `ui-audit` source asks GitHub, with the user's own connected account. */
export interface UiFindingIssues {
  /** The login of the connected account, or undefined while none is connected. */
  account(): string | undefined;
  /** The issue of `repo`, open or closed, whose body holds the finding's marker line; undefined when there is none. */
  find(repo: string, key: string): Promise<{ number: number; url: string } | undefined>;
  /** File the issue on `repo`, with these labels, assigned to these logins. */
  file(repo: string, issue: { title: string; body: string; labels: string[]; assignees: string[] }): Promise<{ number: number; url: string }>;
}
