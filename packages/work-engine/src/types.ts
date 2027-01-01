// The work engine's domain types (issue #3592): the canonical work item, the normalized event and the job
// attribution. Nothing here knows git or GitHub: a repository is one kind of goal, never the shape of the item.

/** Who owns a job's work and which app made it: first-class, the same for a job with a repository or none. */
export interface Attribution {
  owner_user: string;
  app: string;
}

/** Where a work item or an event came from: the plugin that submitted it, when, and the source's own link. */
export interface Provenance {
  plugin_id: string;
  received_at: string;
  source_url?: string;
}

/** How far the engine trusts a work item's text, lowest first. The words of the hopper's trust level. */
export const TRUST_LEVELS = ['quarantined', 'untrusted', 'screened', 'approved', 'trusted', 'owner'] as const;
export type TrustLevel = (typeof TRUST_LEVELS)[number];

export interface Trust {
  level: TrustLevel;
  reason?: string;
}

/** One identity of a work item at a source (`source_kind`: the channel, as `github`, `email`, `local`): the same item can be known to several sources. */
export interface SourceIdentity {
  source: string;
  source_kind: string;
  source_key: string;
}

/** What the work is for: a repository, or a goal in plain words. */
export type RepoOrGoal = { type: 'repo'; repo: string } | { type: 'goal'; goal: string };

/** The canonical work item: one item of work, whatever plugin produced it. */
export interface WorkItem {
  id: string;
  tenant_id: string;
  kind: string;
  title: string;
  summary: string;
  content_hash: string;
  phase: string;
  detail_state: string;
  provenance: Provenance;
  trust: Trust;
  private: boolean;
  private_tags: string[];
  repo_or_goal: RepoOrGoal;
  source_identities: SourceIdentity[];
  attribution: Attribution;
}

/** Who did what the event records. */
export interface EventActor {
  kind: 'user' | 'app' | 'system';
  id: string;
}

/**
 * One event of a source, in the engine's one shape. `(source, source_event_key)` is its idempotency key: the
 * same pair again is the same event. `source_kind` is the channel it came in on. `untrusted_content` marks a payload with text anyone could have written.
 */
export interface NormalizedEvent {
  source: string;
  source_kind: string;
  source_event_key: string;
  work_item_id: string | null;
  event_type: string;
  occurred_at: string;
  actor: EventActor;
  payload: Record<string, unknown>;
  untrusted_content: boolean;
}
