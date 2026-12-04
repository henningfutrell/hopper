// The UI audit loop's events (issue #3232 parts 2–3, design.md "UI audit loop"): an admin's change of its settings, and an
// audit slice's report kept. Part of
// EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { UI_DRIVERS } from '../domain/ui-audit-settings.ts';

export const UI_AUDIT_EVENT_SCHEMAS = {
  'ui_audit.changed': z.strictObject({ by: z.string(), on: z.boolean(), targets: z.array(z.string()), off: z.array(z.string()), drivers: z.array(z.enum(UI_DRIVERS as [string, ...string[]])) }),
  'ui_audit.slice_recorded': z.strictObject({ by: z.string(), target: z.string(), visited: z.number().int(), discovered: z.number().int(), changed: z.number().int(), skipped: z.number().int(), findings: z.number().int(), newFindings: z.number().int() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const UI_AUDIT_EVENT_DOCS = {
  'ui_audit.changed': 'An admin set the UI audit loop\'s settings (issue #3232 part 2, `POST /ui/api/ui-audit`): `on`, the loop on or off; `targets`, the names of the UI audit targets; `off`, the targets turned off; `drivers`, the browser drivers turned on (`playwright` always). `by` is who. Never a target\'s URL, lists or login: GET /api/ui-audit answers them.',
  'ui_audit.slice_recorded': 'An audit slice\'s report was kept (issue #3232 part 3, `POST /ui/api/ui-audit/slices`): the UI graph of `target` now holds its visits. `visited`, the visits kept; `discovered`, the new UI states its links named; `changed`, the states whose controls changed; `skipped`, the visits off the target\'s origin, not kept; `findings`, the UI findings it found; `newFindings`, those kept as a new Signal (the rest were kept before). `by` is who sent it. Never a URL, a page or a finding\'s text: the Signals hold them.',
} as const;

/** Its examples (examples.ts). */
export const UI_AUDIT_EVENT_EXAMPLES = {
  'ui_audit.changed': { by: 'Pat', on: true, targets: ['shop', 'docs'], off: ['docs'], drivers: ['playwright'] },
  'ui_audit.slice_recorded': { by: 'Pat', target: 'shop', visited: 12, discovered: 3, changed: 1, skipped: 0, findings: 2, newFindings: 1 },
} as const;
