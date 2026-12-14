// The agent-call record settings' event (issue #3317, design.md "Agent-call records"): an admin's change of the knobs; and an
// admin's change of an agent route (issue #3329, design.md "Agent routes"); and a read of the audit (issue #3323, design.md "The
// audit read log").
// Part of EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { AUDIT_READ_KINDS } from '../domain/audit-reads.ts';
import { ACTION_VIAS } from '../domain/types.ts';

// `archiveRetentionDays` (issue #3320) and `readLogRetentionDays` (issue #3323): absent in the events kept before each.
const settings = z.strictObject({ on: z.boolean(), retentionDays: z.number().int().min(1), maxRecordBytes: z.number().int().min(1), archiveRetentionDays: z.number().int().min(1).optional(), readLogRetentionDays: z.number().int().min(1).optional() });

// An agent route's agent (issue #3329).
const agent = z.strictObject({ harness: z.string(), provider: z.string(), model: z.string().optional(), effort: z.string().optional() });
const route = z.strictObject({ agent, fallback: agent.optional() });

export const AGENT_CALL_EVENT_SCHEMAS = {
  'agent_calls.settings_changed': z.strictObject({ from: settings, to: settings, by: z.string() }),
  'agent_routes.changed': z.strictObject({ caller: z.string(), tier: z.string(), from: route.optional(), to: route.optional(), reset: z.boolean(), by: z.string() }),
  'audit.read': z.strictObject({
    readId: z.string(), kind: z.enum(AUDIT_READ_KINDS), person: z.string(), via: z.enum(ACTION_VIAS), tokenId: z.string().optional(), grantId: z.string().optional(), label: z.string().optional(),
    record: z.string().optional(), path: z.string().optional(), filters: z.record(z.string(), z.string()).optional(), count: z.number().int().min(0).optional(),
  }),
} as const;

/** Its part of the event reference (docs.ts). */
export const AGENT_CALL_EVENT_DOCS = {
  'agent_calls.settings_changed': 'An admin changed the agent-call record settings (issue #3317, `POST /ui/api/agent-call-settings`): `on`, whether each agent or model call is recorded; `retentionDays`, how many days a record is kept; `maxRecordBytes`, the size cap of a record\'s dialogue; `archiveRetentionDays` (issue #3320), how many days a transcript archive is kept; `readLogRetentionDays` (issue #3323), how many days an entry of the audit read log is kept. `from` and `to` are the settings before and after; `by` is who.',
  'agent_routes.changed': 'An admin changed one agent route (issue #3329, `POST /ui/api/agent-routes`): which agent answers the supporting calls of `caller` at `tier` — its harness, provider, model and effort — and the fallback a call takes when that agent is unavailable. `from` and `to` are the entry before and after; `reset` is true when the shipped default was put back; `by` is who.',
  'audit.read': 'A read of the audit (issue #3323), kept in the audit read log as `readId`, as `terminal.opened` records a read of a pane. `kind` is what was read: `call`, one agent-call record (`GET /api/agent-calls/:id`); `calls`, a list or a search of them (`GET /api/agent-calls`, with its `filters` and `count`); `transcript`, a job\'s transcript; `archive`, `archive-entry` (with its `path`) or `archive-download`, a job\'s transcript archive; `daily-archive-download`, a day\'s; `reads`, the read log itself (`GET /api/audit-reads`), which adds this one event and no more. `record` is the call\'s id, the job\'s or the day; on the job\'s timeline when it names one. `person` and `via` (`ui`, `api`, `cli`) say who and how; through an API token, `tokenId`, `grantId` and `label` name it.',
} as const;

/** Its examples (examples.ts). */
export const AGENT_CALL_EVENT_EXAMPLES = {
  'agent_calls.settings_changed': { from: { on: true, retentionDays: 30, maxRecordBytes: 1048576, archiveRetentionDays: 365, readLogRetentionDays: 365 }, to: { on: true, retentionDays: 14, maxRecordBytes: 1048576, archiveRetentionDays: 365, readLogRetentionDays: 365 }, by: 'Pat' },
  'agent_routes.changed': { caller: 'triage', tier: 'cheap', from: { agent: { harness: 'claude-code', provider: 'anthropic', model: 'haiku' } }, to: { agent: { harness: 'claude-code', provider: 'anthropic', model: 'sonnet', effort: 'low' }, fallback: { harness: 'claude-code', provider: 'anthropic', model: 'haiku' } }, reset: false, by: 'Pat' },
  'audit.read': { readId: 'read-1', kind: 'call', person: 'ada', via: 'api', tokenId: '3f2a9c1d7e8b4a60', grantId: 'grant-1', label: 'audit agent', record: 'call-1' },
} as const;
