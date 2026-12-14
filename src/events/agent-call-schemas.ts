// The agent-call record settings' event (issue #3317, design.md "Agent-call records"): an admin's change of the knobs; and an
// admin's change of an agent route (issue #3329, design.md "Agent routes").
// Part of EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';

// `archiveRetentionDays` (issue #3320): absent in the events kept before it.
const settings = z.strictObject({ on: z.boolean(), retentionDays: z.number().int().min(1), maxRecordBytes: z.number().int().min(1), archiveRetentionDays: z.number().int().min(1).optional() });

// An agent route's agent (issue #3329).
const agent = z.strictObject({ harness: z.string(), provider: z.string(), model: z.string().optional(), effort: z.string().optional() });
const route = z.strictObject({ agent, fallback: agent.optional() });

export const AGENT_CALL_EVENT_SCHEMAS = {
  'agent_calls.settings_changed': z.strictObject({ from: settings, to: settings, by: z.string() }),
  'agent_routes.changed': z.strictObject({ caller: z.string(), tier: z.string(), from: route.optional(), to: route.optional(), reset: z.boolean(), by: z.string() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const AGENT_CALL_EVENT_DOCS = {
  'agent_calls.settings_changed': 'An admin changed the agent-call record settings (issue #3317, `POST /ui/api/agent-call-settings`): `on`, whether each agent or model call is recorded; `retentionDays`, how many days a record is kept; `maxRecordBytes`, the size cap of a record\'s dialogue; `archiveRetentionDays` (issue #3320), how many days a transcript archive is kept. `from` and `to` are the settings before and after; `by` is who.',
  'agent_routes.changed': 'An admin changed one agent route (issue #3329, `POST /ui/api/agent-routes`): which agent answers the supporting calls of `caller` at `tier` — its harness, provider, model and effort — and the fallback a call takes when that agent is unavailable. `from` and `to` are the entry before and after; `reset` is true when the shipped default was put back; `by` is who.',
} as const;

/** Its examples (examples.ts). */
export const AGENT_CALL_EVENT_EXAMPLES = {
  'agent_calls.settings_changed': { from: { on: true, retentionDays: 30, maxRecordBytes: 1048576, archiveRetentionDays: 365 }, to: { on: true, retentionDays: 14, maxRecordBytes: 1048576, archiveRetentionDays: 365 }, by: 'Pat' },
  'agent_routes.changed': { caller: 'triage', tier: 'cheap', from: { agent: { harness: 'claude-code', provider: 'anthropic', model: 'haiku' } }, to: { agent: { harness: 'claude-code', provider: 'anthropic', model: 'sonnet', effort: 'low' }, fallback: { harness: 'claude-code', provider: 'anthropic', model: 'haiku' } }, reset: false, by: 'Pat' },
} as const;
