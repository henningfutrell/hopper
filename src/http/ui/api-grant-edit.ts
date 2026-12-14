// Editing a grant (issue #3312, design.md "Editing a grant"): `update` on POST /ui/api/api-tokens changes a live grant's
// scopes, role, box flag and limits in place, under the checks a mint makes and the admin's knobs. The grant keeps its id,
// its refresh token, its API tokens and its key binding: the agent changes nothing on its side. Its tokens read the new
// scopes and limits at their next request (the door reads the live grant), and take the new role and box flag at once.
import { z } from 'zod';
import { ACCESS_UNAVAILABLE, API_TOKEN_MINUTES, UI_ROLES, type AccessAnswer, type ApiGrantView, type ApiTokenSettings, type UiRole } from '../../domain/types.ts';
import { CREDENTIAL_USE_RETENTION } from '../../domain/credential-uses.ts';
import { DELEGATE_PRESET } from '../../domain/delegates.ts';
import { GRANT_EDIT_FIELDS, ceilingRefusal, changedFields, type GrantEditSettings, type GrantPermissions } from '../../domain/grant-edits.ts';
import { GRANT_LIMITS_MAX, limitsProblem, normalLimits } from '../../domain/grant-limits.ts';
import { presetOf, type ScopeRegistry } from '../../domain/scope-registry.ts';
import { scopeProblem } from '../../domain/token-scopes.ts';
import { HttpError } from '../errors.ts';
import type { ApiGrants } from './api-grants.ts';
import { actingOf, type UiSession } from './sessions.ts';

const scopeList = z.array(z.string().trim()).max(64).optional();
const list = (most: number) => z.array(z.string().trim().max(most)).max(GRANT_LIMITS_MAX).optional();

/** The `update` action's body: the grant, and only the fields to change. */
export const grantUpdateBody = z.strictObject({
  action: z.literal('update'), id: z.string().regex(/^[0-9a-f]{16}$/, 'an id: 16 hex digits'),
  // `scopes` and `preset` replace the scope set (as at a mint, the preset's and these); `addScopes` and `removeScopes` then change it.
  scopes: scopeList, addScopes: scopeList, removeScopes: scopeList, preset: z.string().trim().max(64).optional(),
  role: z.enum(UI_ROLES).optional(), box: z.boolean().optional(),
  // A list named replaces that list; an empty one ends that limit. A list not named stays.
  limits: z.strictObject({ repos: list(200), sources: list(64) }).optional(),
});
export type GrantUpdate = z.output<typeof grantUpdateBody>;

export const GRANT_EDIT_DOC = `\`update\` (issue #3312): change one of the user's live grants in place, by its \`id\`: \`scopes\` and \`preset\` replace its scopes (as at a mint), \`addScopes\` and \`removeScopes\` add and remove single ones, \`role\`, \`box\`, and \`limits\` (\`{ repos?, sources? }\`: a list named replaces that list, an empty one ends it). Only the fields named change. The grant keeps its id, its refresh token, its API tokens and its key binding: its tokens get the new permissions at their next request, with no refresh. Checked as a mint is: the role at most the caller's, a box grant only when Access allows \`api_token#can_run_on_box\`, each scope one that covers a route, a delegate approver's scopes not changed; an API token caller (only when the admin allows it) may not give more than its own grant's scopes, role, box flag and limits. The admin's knobs (\`grantEdits\` in \`POST /ui/api/api-tokens/settings\`) may turn edits off, or allow only some fields (403). Answers the grant (\`ApiGrantView\`); recorded as \`api_grant.updated\`, with who changed it and the permissions before and after. 404 when the id names no live grant of the user; 400 for a scope that covers no route, an unknown preset, malformed limits, or no change.`;

type Deps = {
  grants: ApiGrants; registry: ScopeRegistry; known: readonly string[];
  /** Access's answer for an API token of the grant with this role and box flag, as at a mint (apiTokenAnswer). */
  answer: (s: Pick<UiSession, 'userId' | 'token' | 'box' | 'grantId'>, role: UiRole, box: boolean) => Promise<AccessAnswer>;
};

/** The grant's permissions after the edit: checked as a mint checks them, not yet against the caller's ceiling. */
function nextPermissions(d: Deps, g: GrantPermissions & { delegate?: unknown }, edit: GrantUpdate): GrantPermissions {
  const scopesNamed = edit.scopes !== undefined || edit.preset !== undefined || edit.addScopes !== undefined || edit.removeScopes !== undefined;
  if (g.delegate && scopesNamed) throw new HttpError(400, 'a delegate approver holds its preset\'s scopes only: its scopes do not change');
  const preset = edit.preset === undefined ? undefined : presetOf(d.registry, edit.preset);
  if (edit.preset !== undefined && !preset) throw new HttpError(400, `no preset ${JSON.stringify(edit.preset)}: GET /api/scopes lists the presets (${d.registry.presets.map((p) => p.id).join(', ')})`);
  if (preset?.id === DELEGATE_PRESET) throw new HttpError(400, `a grant does not become a delegate approver by an edit: mint one with the preset ${DELEGATE_PRESET}`);
  const replaced = edit.scopes !== undefined || preset !== undefined;
  const removed = new Set(edit.removeScopes ?? []);
  const scopes = [...new Set([...(replaced ? [...(preset?.scopes ?? []), ...(edit.scopes ?? [])] : g.scopes), ...(edit.addScopes ?? [])])].filter((p) => !removed.has(p));
  if (scopes.length === 0) throw new HttpError(400, 'a grant holds at least one scope');
  const problems = scopes.filter((p) => !g.scopes.includes(p)).map((p) => scopeProblem(p, d.known)).filter((p): p is string => p !== undefined);
  if (problems.length) throw new HttpError(400, problems.join('; '));
  let limits = g.limits;
  if (edit.limits !== undefined) {
    const merged = { repos: edit.limits.repos ?? g.limits?.repos ?? [], sources: edit.limits.sources ?? g.limits?.sources ?? [] };
    const problem = limitsProblem(merged);
    if (problem) throw new HttpError(400, problem);
    limits = normalLimits(merged);
  }
  return { role: edit.role ?? g.role, scopes: scopes.sort(), box: edit.box ?? preset?.box ?? g.box, ...(limits ? { limits } : {}) };
}

/** The `update` action, as the session `s` asks it: the edited grant's view, or an HttpError. */
export async function editGrant(d: Deps, s: UiSession, edit: GrantUpdate): Promise<ApiGrantView> {
  const knobs = d.grants.settings().grantEdits;
  if (!knobs.on) throw new HttpError(403, 'the hopper\'s admin turned grant edits off: revoke the grant and mint a new one');
  if (s.kind === 'api' && !knobs.apiTokens) throw new HttpError(403, 'an API token may not edit a grant: a person edits it from the UI, or the admin allows API tokens to');
  const g = d.grants.live(edit.id);
  if (!g || g.userId !== s.userId) throw new HttpError(404, `no live grant ${edit.id}`);
  const before: GrantPermissions = { role: g.role, scopes: g.scopes, box: g.box === true, ...(g.limits ? { limits: g.limits } : {}) };
  const next = nextPermissions(d, { ...before, ...(g.delegate ? { delegate: g.delegate } : {}) }, edit);
  const fields = changedFields(before, next);
  if (fields.length === 0) throw new HttpError(400, 'the edit changes nothing');
  const closed = fields.filter((f) => !knobs.fields.includes(f));
  if (closed.length) throw new HttpError(403, `the hopper's admin does not allow edits of a grant's ${closed.join(', ')} (allowed: ${GRANT_EDIT_FIELDS.filter((f) => knobs.fields.includes(f)).join(', ') || 'none'})`);
  const own = s.grantId === undefined ? undefined : d.grants.live(s.grantId);
  const over = ceilingRefusal({ role: s.role, apiToken: s.kind === 'api', box: s.box === true, ...(own ? { grant: { scopes: own.scopes, ...(own.limits ? { limits: own.limits } : {}) } } : {}) }, next, d.known);
  if (over) throw new HttpError(403, over);
  // Access decides the grant's role and box flag as at a mint.
  const a = await d.answer({ userId: g.userId, token: '', grantId: g.id, ...(next.box ? { box: true as const } : {}) }, next.role, next.box);
  if (!a.allowed) throw new HttpError(a.unavailable ? 503 : 403, a.unavailable ? `${ACCESS_UNAVAILABLE}: ${a.reason}` : `the grant is not changed: ${a.reason}`);
  const view = d.grants.edit(s.userId, g.id, next, actingOf(s));
  if (!view) throw new HttpError(404, `no live grant ${edit.id}`);
  console.warn(`hopper: grant ${g.id} (${g.label}) of user ${s.userId} edited (${fields.join(', ')}): role ${next.role}, scopes ${next.scopes.join(' ')}${next.box ? ', box' : ''}`);
  return view;
}

/** The admin's API token settings (POST /ui/api/api-tokens/settings): the API-token lifetime, the grant edit knobs, or both. */
export const apiTokenSettingsBody = z.strictObject({
  tokenMinutes: z.number().int().min(API_TOKEN_MINUTES.min).max(API_TOKEN_MINUTES.max).optional(),
  grantEdits: z.strictObject({ on: z.boolean().optional(), apiTokens: z.boolean().optional(), fields: z.array(z.enum(GRANT_EDIT_FIELDS)).max(GRANT_EDIT_FIELDS.length).optional() }).optional(),
  // The key history's retention in days (issue #3407).
  usageRetentionDays: z.number().int().min(CREDENTIAL_USE_RETENTION.min).max(CREDENTIAL_USE_RETENTION.max).optional(),
}).refine((b) => b.tokenMinutes !== undefined || b.grantEdits !== undefined || b.usageRetentionDays !== undefined, { message: 'name tokenMinutes, grantEdits, usageRetentionDays, or more than one' });

/** Keep what the admin asked: a knob not named stays as it is. Answers the settings as they are now. */
export function saveApiTokenSettings(grants: ApiGrants, asked: z.output<typeof apiTokenSettingsBody>): ApiTokenSettings {
  if (asked.tokenMinutes !== undefined) {
    grants.setTokenMinutes(asked.tokenMinutes);
    console.warn(`hopper: the API-token lifetime is now ${asked.tokenMinutes} minutes`);
  }
  const e = asked.grantEdits;
  if (e !== undefined) {
    const was = grants.settings().grantEdits;
    const next: GrantEditSettings = { on: e.on ?? was.on, apiTokens: e.apiTokens ?? was.apiTokens, fields: e.fields === undefined ? was.fields : GRANT_EDIT_FIELDS.filter((f) => e.fields!.includes(f)) };
    grants.setGrantEdits(next);
    console.warn(`hopper: grant edits are now ${next.on ? `on (${next.fields.join(', ') || 'no field'}${next.apiTokens ? ', API tokens too' : ''})` : 'off'}`);
  }
  if (asked.usageRetentionDays !== undefined) grants.setUsageRetentionDays(asked.usageRetentionDays);
  return grants.settings();
}
