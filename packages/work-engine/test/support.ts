import type { NormalizedEvent, PluginManifest, WorkItem } from '../src/index.ts';

export const manifest = (over: Partial<PluginManifest> = {}): PluginManifest => ({
  id: 'issues-tracker',
  version: '1.0.0',
  capabilities: { webhooks: true, polling: true, twoWay: true, freeForm: false },
  subscriptions: [{ event_type: 'work_item.done' }],
  ...over,
});

export const event = (over: Partial<NormalizedEvent> = {}): NormalizedEvent => ({
  source: 'issues-tracker',
  source_kind: 'local',
  source_event_key: 'evt-1',
  work_item_id: 'wi-1',
  event_type: 'work_item.done',
  occurred_at: '2027-01-01T00:00:00.000Z',
  actor: { kind: 'user', id: 'u-1' },
  payload: {},
  untrusted_content: false,
  ...over,
});

export const workItem = (over: Partial<WorkItem> = {}): WorkItem => ({
  id: 'wi-1',
  tenant_id: 'tenant-1',
  kind: 'task',
  title: 'Weekly report',
  summary: 'Write the weekly report.',
  content_hash: 'sha256:abc',
  phase: 'queued',
  detail_state: 'new',
  provenance: { plugin_id: 'notes', received_at: '2027-01-01T00:00:00.000Z' },
  trust: { level: 'approved' },
  private: true,
  private_tags: [],
  repo_or_goal: { type: 'goal', goal: 'weekly report' },
  source_identities: [{ source: 'notes', source_kind: 'local', source_key: 'note-1' }],
  attribution: { owner_user: 'user-7', app: 'notes-app' },
  ...over,
});
