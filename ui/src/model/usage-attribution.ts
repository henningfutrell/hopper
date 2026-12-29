// Usage projects in Settings (issue #3021 part 3), an admin's: the projects as JSON a person edits and whether item labels
// count, and what a save sends. The daemon checks the rest and says why it refuses. Pure.
import type { UsageAttributionSettings } from './wire.ts';

export interface AttributionDraft { projects: string; labels: boolean }

export const attributionDraftOf = (s: UsageAttributionSettings): AttributionDraft => ({ projects: JSON.stringify(s.projects, null, 2), labels: s.labels });

/** What a save of the usage projects sends: the fields that differ, each whole (undefined: nothing), or why it is refused. */
export function attributionPatch(s: UsageAttributionSettings, d: AttributionDraft): { ok: true; patch: Partial<UsageAttributionSettings> | undefined } | { ok: false; error: string } {
  let projects: unknown;
  try { projects = JSON.parse(d.projects); } catch { return { ok: false, error: 'Projects: not JSON' }; }
  if (!Array.isArray(projects)) return { ok: false, error: 'Projects: not a list' };
  const patch: Partial<UsageAttributionSettings> = {};
  if (JSON.stringify(projects) !== JSON.stringify(s.projects)) patch.projects = projects as UsageAttributionSettings['projects'];
  if (d.labels !== s.labels) patch.labels = d.labels;
  return { ok: true, patch: Object.keys(patch).length > 0 ? patch : undefined };
}
