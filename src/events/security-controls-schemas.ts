// The security controls' event (issue #3176, design.md "Security controls"): an admin's change of the setting. Part of
// EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { SECURITY_CONTROLS } from '../domain/security-controls.ts';

export const SECURITY_CONTROLS_EVENT_SCHEMAS = {
  'security_controls.changed': z.strictObject({ by: z.string(), orgs: z.number().int(), repos: z.number().int(), machines: z.number().int(), on: z.array(z.enum(SECURITY_CONTROLS)) }),
} as const;

/** Its part of the event reference (docs.ts). */
export const SECURITY_CONTROLS_EVENT_DOCS = {
  'security_controls.changed': 'An admin set the user\'s security controls (issue #3176, `POST /ui/api/security-controls`): `orgs`, `repos` and `machines`, how many of each scope set a control of their own; `on`, the controls on in any scope (`fencing`, `fencingRaw`, `toolPinning`, `mcpRegistry`, `a2aGateway`, `promptFilters`, `policyHook`). `by` is who. Never the scopes themselves: GET /api/security-controls reads them. It applies at the next use, with no restart.',
} as const;

/** Its examples (examples.ts). */
export const SECURITY_CONTROLS_EVENT_EXAMPLES = {
  'security_controls.changed': { by: 'Pat', orgs: 1, repos: 2, machines: 0, on: ['fencing', 'toolPinning'] },
} as const;
