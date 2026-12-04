// The UI audit loop as the UI shows it (issue #3232 parts 2–3, 6), in Settings → UI audit: the targets as JSON a person edits and
// the daemon checks, and each target's coverage as one line and a compact list of its routes (issue #2353), with the
// open UI findings beside each route, and how its last audit slice ran (part 6), and each target's login and its grant (part
// 9). Pure.
import type { UiCoverage } from '../../../src/domain/ui-audit-coverage.ts';
import type { UiAuditSettings } from '../../../src/domain/ui-audit-settings.ts';

/** A target's login as the view says it (part 9): its vault secret, its login page, and a person's grant while it holds. */
export interface UiLoginView { target: string; vaultItem: string; route: string; grant?: { by: string; at: string } }

/** `GET /api/ui-audit` and the answer of its POSTs. */
export interface UiAuditView { settings: UiAuditSettings; coverage: UiCoverage[]; logins?: UiLoginView[] }

/** Whether `v` is that answer: a fake answers `{}` for a route it does not know. */
export const isUiAuditView = (v: unknown): v is UiAuditView =>
  typeof v === 'object' && v !== null && Array.isArray((v as UiAuditView).settings?.targets) && Array.isArray((v as UiAuditView).coverage);

export const UI_AUDIT_NOTE = 'The UI audit loop walks each target app a slice at a time, in a sandbox box, and keeps a graph of its pages. Its browser runs in a box the hopper starts, or on Kubernetes (the server of the target), never on the host of the hopper; a browser driver plugin reaches it. It never deletes, pays, sends or changes permissions. A login is named by its vault secret only, and a slice reads it only after a person grants the target its login; a change of where the login goes takes the grant back. The deploy monitor of a target (a monitor plugin) marks every page changed after a deploy, so the next slices walk them first. With no target, nothing runs.';

/** The targets as the text a person edits: JSON, two spaces. */
export const formatTargets = (s: UiAuditSettings): string => JSON.stringify(s.targets, null, 2);

/** Read the edited text back: a list of targets, or why not. The daemon checks each target. */
export function parseTargets(text: string): { targets: unknown[] } | { error: string } {
  if (text.trim() === '') return { targets: [] };
  let v: unknown;
  try { v = JSON.parse(text); } catch { return { error: 'The targets are not JSON' }; }
  return Array.isArray(v) ? { targets: v } : { error: 'The targets are a JSON list: [ { "name": …, "baseUrl": … } ]' };
}

/** A target's login and its grant, in one line (part 9). */
export const loginLine = (l: UiLoginView): string =>
  `Login of ${l.target}: vault secret ${l.vaultItem} at ${l.route} · ${l.grant ? `granted by ${l.grant.by}` : 'not granted: no slice logs in'}`;

/** One target's coverage in one line. */
export function coverageLine(c: UiCoverage): string {
  if (c.states === 0) return `${c.target}: no page seen yet${c.on ? '' : ' (off)'}`;
  const changed = c.changed > 0 ? `, ${c.changed} changed` : '';
  const findings = c.findings > 0 ? `, ${c.findings} open ${c.findings === 1 ? 'finding' : 'findings'}` : '';
  return `${c.target}: ${c.visited} of ${c.states} pages visited${changed}${findings}${c.on ? '' : ' (off)'}; next: ${c.frontier.slice(0, 3).join(', ')}`;
}

const STOPS: Record<string, string> = {
  steps: 'ended at its step budget', time: 'ended at its time budget', frontier: 'no page was left to visit',
  driver: 'the browser failed three times in a row', stopped: 'the hopper stopped',
};

/** How the target's last audit slice ran (part 6), in one line. */
export function runLine(c: UiCoverage): string {
  const r = c.lastRun;
  if (!r) return 'No audit slice has run yet';
  if (r.endedAt === undefined) return `An audit slice runs since ${r.startedAt}`;
  if (r.stopped === 'failed') return `Last audit slice failed: ${r.problem ?? 'no reason was kept'}`;
  return `Last audit slice: ${r.visits ?? 0} ${r.visits === 1 ? 'visit' : 'visits'}, ${STOPS[r.stopped ?? ''] ?? r.stopped ?? 'ended'}`;
}
