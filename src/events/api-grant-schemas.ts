// The grants' events (issue #881, design.md "Grants and refresh tokens"): a grant minted, refreshed, a spent refresh token
// sent again, a grant ended, a grant edited (issue #3312), and the API token settings changed. Part of EVENT_SCHEMAS
// (schemas.ts). Never a token.
import { z } from 'zod';
import { ACTION_VIAS, GRANT_END_REASONS, UI_ROLES } from '../domain/types.ts';
import { GRANT_EDIT_FIELDS } from '../domain/grant-edits.ts';

const strict = z.strictObject;
const grant = { grant: z.string(), label: z.string(), holder: z.string().optional() };
const permissions = strict({
  role: z.enum(UI_ROLES), scopes: z.array(z.string()), box: z.boolean(),
  limits: strict({ repos: z.array(z.string()).optional(), sources: z.array(z.string()).optional() }).optional(),
});

export const API_GRANT_EVENT_SCHEMAS = {
  'api_grant.minted': strict({
    ...grant, role: z.enum(UI_ROLES), scopes: z.array(z.string()), box: z.boolean(), endsAt: z.iso.datetime().nullable(), tokenMinutes: z.number().int(),
  }),
  'api_grant.refreshed': strict({ grant: z.string(), from: z.string() }),
  'api_grant.reuse_detected': strict({ ...grant, from: z.string() }),
  'api_grant.revoked': strict({ ...grant, reason: z.enum(GRANT_END_REASONS) }),
  'api_grant.updated': strict({ ...grant, by: z.string(), via: z.enum(ACTION_VIAS), fields: z.array(z.enum(GRANT_EDIT_FIELDS)), before: permissions, after: permissions }),
  'api_tokens.settings_changed': strict({
    tokenMinutes: z.number().int(),
    grantEdits: strict({ on: z.boolean(), apiTokens: z.boolean(), fields: z.array(z.enum(GRANT_EDIT_FIELDS)) }).optional(),
    usageRetentionDays: z.number().int().optional(),
  }),
} as const;
