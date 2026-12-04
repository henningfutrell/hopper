// The UI audit loop's events (issue #3232 parts 2–5, 9, design.md "UI audit loop"): an admin's change of its settings, an
// audit slice's report kept, an approved UI finding written as an issue, and a target's login grant given or taken back. Part of
// EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { UI_DRIVERS } from '../domain/ui-audit-settings.ts';

export const UI_AUDIT_EVENT_SCHEMAS = {
  'ui_audit.changed': z.strictObject({ by: z.string(), on: z.boolean(), targets: z.array(z.string()), off: z.array(z.string()), drivers: z.array(z.enum(UI_DRIVERS as [string, ...string[]])) }),
  'ui_audit.slice_recorded': z.strictObject({ by: z.string(), target: z.string(), visited: z.number().int(), discovered: z.number().int(), changed: z.number().int(), skipped: z.number().int(), findings: z.number().int(), newFindings: z.number().int(), deploy: z.enum(['first', 'same', 'changed', 'unread']).optional() }),
  'ui_audit.finding_written': z.strictObject({ source: z.string(), key: z.string(), repo: z.string(), number: z.number().int(), url: z.string(), existing: z.boolean() }),
  'ui_audit.login_granted': z.strictObject({ by: z.string(), target: z.string(), vaultItem: z.string() }),
  'ui_audit.login_revoked': z.strictObject({ by: z.string(), target: z.string() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const UI_AUDIT_EVENT_DOCS = {
  'ui_audit.changed': 'An admin set the UI audit loop\'s settings (issue #3232 part 2, `POST /ui/api/ui-audit`): `on`, the loop on or off; `targets`, the names of the UI audit targets; `off`, the targets turned off; `drivers`, the browser drivers turned on (`playwright` always). `by` is who. Never a target\'s URL, lists or login: GET /api/ui-audit answers them.',
  'ui_audit.slice_recorded': 'An audit slice\'s report was kept (issue #3232 part 3, `POST /ui/api/ui-audit/slices`): the UI graph of `target` now holds its visits. `visited`, the visits kept; `discovered`, the new UI states its links named; `changed`, the states whose controls changed; `skipped`, the visits off the target\'s origin, not kept; `findings`, the UI findings it found; `newFindings`, those kept as a new Signal (the rest were kept before). `deploy` (part 5), only for a target that names a deploy monitor: `first`, its first deploy mark was taken; `same`, no deploy; `changed`, a new deploy, which marked every UI state changed before the visits; `unread`, the monitor could not read it, and nothing changed. `by` is who sent it. Never a URL, a page or a finding\'s text: the Signals hold them.',
  'ui_audit.finding_written': 'A person approved a UI finding\'s request card, and the `ui-audit` job source `source` wrote it as an issue (issue #3232 part 4): `key`, the finding key; `repo`, the repository; `number` and `url`, the issue. `existing`: an issue, open or closed, already held the finding\'s marker, and none was filed. A filed issue has the source\'s label and is assigned to the connected account, so the account\'s job source takes it.',
  'ui_audit.login_granted': 'A person granted the UI audit target `target` its login (issue #3232 part 9, `POST /ui/api/ui-audit/login-grants`), after Access: its audit slices may read the vault secret `vaultItem` and log in with it in their browser session. The grant covers the target\'s login, URL, driver and browser server as they are now; a save that changes one of them takes it back. `by` is who. Never the value: `vault.step_delivered` records each read.',
  'ui_audit.login_revoked': 'A person took back the login grant of the UI audit target `target` (issue #3232 part 9): its audit slices no longer read its login. `by` is who.',
} as const;

/** Its examples (examples.ts). */
export const UI_AUDIT_EVENT_EXAMPLES = {
  'ui_audit.changed': { by: 'Pat', on: true, targets: ['shop', 'docs'], off: ['docs'], drivers: ['playwright'] },
  'ui_audit.slice_recorded': { by: 'Pat', target: 'shop', visited: 12, discovered: 3, changed: 1, skipped: 0, findings: 2, newFindings: 1, deploy: 'same' },
  'ui_audit.login_granted': { by: 'Pat', target: 'shop', vaultItem: 'SHOP_LOGIN' },
  'ui_audit.login_revoked': { by: 'Pat', target: 'shop' },
  'ui_audit.finding_written': { source: 'ui-findings', key: 'ui-audit:shop:console-error:/cart:0123456789abcdef', repo: 'octo/shop', number: 42, url: 'https://github.com/octo/shop/issues/42', existing: false },
} as const;
