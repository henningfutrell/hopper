// The UI audit loop's events (issue #3232 part 2, design.md "UI audit loop"): an admin's change of its settings. Part of
// EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { UI_DRIVERS } from '../domain/ui-audit-settings.ts';

export const UI_AUDIT_EVENT_SCHEMAS = {
  'ui_audit.changed': z.strictObject({ by: z.string(), on: z.boolean(), targets: z.array(z.string()), off: z.array(z.string()), drivers: z.array(z.enum(UI_DRIVERS as [string, ...string[]])) }),
} as const;

/** Its part of the event reference (docs.ts). */
export const UI_AUDIT_EVENT_DOCS = {
  'ui_audit.changed': 'An admin set the UI audit loop\'s settings (issue #3232 part 2, `POST /ui/api/ui-audit`): `on`, the loop on or off; `targets`, the names of the UI audit targets; `off`, the targets turned off; `drivers`, the browser drivers turned on (`playwright` always). `by` is who. Never a target\'s URL, lists or login: GET /api/ui-audit answers them.',
} as const;

/** Its examples (examples.ts). */
export const UI_AUDIT_EVENT_EXAMPLES = {
  'ui_audit.changed': { by: 'Pat', on: true, targets: ['shop', 'docs'], off: ['docs'], drivers: ['playwright'] },
} as const;
