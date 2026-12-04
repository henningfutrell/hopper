// The monitor settings' event (issue #3175 part 7, design.md "Wake-on-change monitors"): an admin's change of the setting.
// Part of EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { MONITOR_KINDS } from '../domain/monitor-settings.ts';
import { CHANGE_KINDS } from '../domain/monitor-changes.ts';

export const MONITOR_SETTINGS_EVENT_SCHEMAS = {
  'monitor_settings.changed': z.strictObject({ by: z.string(), orgs: z.number().int(), repos: z.number().int(), sources: z.number().int(), off: z.array(z.enum(MONITOR_KINDS)), narrowed: z.array(z.enum(CHANGE_KINDS as [string, ...string[]])).optional() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const MONITOR_SETTINGS_EVENT_DOCS = {
  'monitor_settings.changed': 'An admin set the wake-on-change monitors\' settings (issue #3175 part 7, `POST /ui/api/monitor-settings`): `orgs`, `repos` and `sources`, how many of each scope set something of their own; `off`, the monitor kinds off in any scope (`pull_request`, `issue`, `branch`, `deployment`, `signal`); `narrowed` (part 8), the kinds that wake a job on some of their changes only in any scope (`pull_request`, `issue`, `branch`, `deployment`). `by` is who. Never the scopes themselves: GET /api/monitor-settings answers them.',
} as const;

/** Its examples (examples.ts). */
export const MONITOR_SETTINGS_EVENT_EXAMPLES = {
  'monitor_settings.changed': { by: 'Pat', orgs: 1, repos: 2, sources: 0, off: ['deployment'], narrowed: ['pull_request'] },
} as const;
