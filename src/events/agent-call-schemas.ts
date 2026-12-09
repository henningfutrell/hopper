// The agent-call record settings' event (issue #3317, design.md "Agent-call records"): an admin's change of the knobs.
// Part of EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';

// `archiveRetentionDays` (issue #3320): absent in the events kept before it.
const settings = z.strictObject({ on: z.boolean(), retentionDays: z.number().int().min(1), maxRecordBytes: z.number().int().min(1), archiveRetentionDays: z.number().int().min(1).optional() });

export const AGENT_CALL_EVENT_SCHEMAS = {
  'agent_calls.settings_changed': z.strictObject({ from: settings, to: settings, by: z.string() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const AGENT_CALL_EVENT_DOCS = {
  'agent_calls.settings_changed': 'An admin changed the agent-call record settings (issue #3317, `POST /ui/api/agent-call-settings`): `on`, whether each agent or model call is recorded; `retentionDays`, how many days a record is kept; `maxRecordBytes`, the size cap of a record\'s dialogue; `archiveRetentionDays` (issue #3320), how many days a transcript archive is kept. `from` and `to` are the settings before and after; `by` is who.',
} as const;

/** Its examples (examples.ts). */
export const AGENT_CALL_EVENT_EXAMPLES = {
  'agent_calls.settings_changed': { from: { on: true, retentionDays: 30, maxRecordBytes: 1048576, archiveRetentionDays: 365 }, to: { on: true, retentionDays: 14, maxRecordBytes: 1048576, archiveRetentionDays: 365 }, by: 'Pat' },
} as const;
