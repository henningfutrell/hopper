// The UI audit loop as the UI shows it (issue #3232 parts 2–3), in Settings → UI audit: the targets as JSON a person edits and
// the daemon checks, and each target's coverage as one line and a compact list of its routes (issue #2353), with the
// open UI findings beside each route. Pure.
import type { UiCoverage } from '../../../src/domain/ui-audit-coverage.ts';
import type { UiAuditSettings } from '../../../src/domain/ui-audit-settings.ts';

/** `GET /api/ui-audit` and the answer of its POST. */
export interface UiAuditView { settings: UiAuditSettings; coverage: UiCoverage[] }

/** Whether `v` is that answer: a fake answers `{}` for a route it does not know. */
export const isUiAuditView = (v: unknown): v is UiAuditView =>
  typeof v === 'object' && v !== null && Array.isArray((v as UiAuditView).settings?.targets) && Array.isArray((v as UiAuditView).coverage);

export const UI_AUDIT_NOTE = 'The UI audit loop walks each target app a slice at a time, in a sandbox box, and keeps a graph of its pages. It never deletes, pays, sends or changes permissions. A login is named by its vault item only. The deploy monitor of a target (a monitor plugin) marks every page changed after a deploy, so the next slices walk them first. With no target, nothing runs.';

/** The targets as the text a person edits: JSON, two spaces. */
export const formatTargets = (s: UiAuditSettings): string => JSON.stringify(s.targets, null, 2);

/** Read the edited text back: a list of targets, or why not. The daemon checks each target. */
export function parseTargets(text: string): { targets: unknown[] } | { error: string } {
  if (text.trim() === '') return { targets: [] };
  let v: unknown;
  try { v = JSON.parse(text); } catch { return { error: 'The targets are not JSON' }; }
  return Array.isArray(v) ? { targets: v } : { error: 'The targets are a JSON list: [ { "name": …, "baseUrl": … } ]' };
}

/** One target's coverage in one line. */
export function coverageLine(c: UiCoverage): string {
  if (c.states === 0) return `${c.target}: no page seen yet${c.on ? '' : ' (off)'}`;
  const changed = c.changed > 0 ? `, ${c.changed} changed` : '';
  const findings = c.findings > 0 ? `, ${c.findings} open ${c.findings === 1 ? 'finding' : 'findings'}` : '';
  return `${c.target}: ${c.visited} of ${c.states} pages visited${changed}${findings}${c.on ? '' : ' (off)'}; next: ${c.frontier.slice(0, 3).join(', ')}`;
}
