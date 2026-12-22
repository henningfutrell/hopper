// The health list (issue #3341) as the UI reads it: GET /api/red read with care, the banner's line, each source's label,
// and the settings patch a save sends. Pure.

export const RED_SOURCES = ['agent-call', 'room-watcher', 'source-sync', 'outbox', 'plugin', 'lane', 'landing-batch', 'update', 'component-watcher', 'job-failure', 'mcp-server'] as const;
export type RedSource = (typeof RED_SOURCES)[number];

/** Each source in plain words, as the page and Settings name it. */
export const RED_SOURCE_LABEL: Record<RedSource, string> = {
  'agent-call': 'Agent calls', 'room-watcher': 'Waiting room watcher', 'source-sync': 'Job source syncs', outbox: 'GitHub writes of intake',
  plugin: 'Plugins', lane: 'Lanes', 'landing-batch': 'Landing batches', update: 'Self-update', 'component-watcher': 'Component watchers', 'job-failure': 'Job failures',
  'mcp-server': 'Shared MCP servers',
};

export interface RedFix { text: string; command?: string; setting?: string }
export interface RedRelated { project?: string; repo?: string; jobId?: string; issue?: string; agentCallId?: string; url?: string }
export interface RedItem {
  id: string; source: RedSource; subsystem: string; severity: 'critical' | 'warning'; what: string;
  firstSeen: string; lastSeen: string; count: number; related: RedRelated; cause: string; fix: RedFix; clearedAt?: string;
}
export interface RedList { at: string; red: number; items: RedItem[] }
export interface RedSettings { off: RedSource[]; criticalAt: number; clearedMinutes: number; windowHours: number }

const isItem = (v: unknown): v is RedItem => {
  const i = v as Partial<RedItem> | null;
  return !!i && typeof i.id === 'string' && typeof i.what === 'string' && typeof i.count === 'number' && typeof i.cause === 'string' && typeof i.fix?.text === 'string'
    && (RED_SOURCES as readonly string[]).includes(i.source as string) && (i.severity === 'critical' || i.severity === 'warning');
};

/** The list as read; null when the answer is not one. An item that is not one is left out. */
export function asRedList(v: unknown): RedList | null {
  const l = v as Partial<RedList> | null;
  if (!l || typeof l.red !== 'number' || !Array.isArray(l.items)) return null;
  return { at: typeof l.at === 'string' ? l.at : '', red: l.red, items: l.items.filter(isItem).map((i) => ({ ...i, related: i.related ?? {} })) };
}

/** The banner's line while an item is red: how many, and the first ones' what; null when none is red. */
export function redBannerLine(l: RedList | null, most = 3): string | null {
  const red = l?.items.filter((i) => i.clearedAt === undefined) ?? [];
  if (red.length === 0) return null;
  const named = red.slice(0, most).map((i) => i.what).join('; ');
  return `${red.length === 1 ? '1 part of the hopper is red' : `${red.length} parts of the hopper are red`}: ${named}${red.length > most ? '; …' : ''}`;
}

/** The patch of the draft over the saved settings, or why it cannot be saved; no patch: nothing changed. */
export function redSettingsPatch(saved: RedSettings, draft: { off: RedSource[]; criticalAt: string; clearedMinutes: string; windowHours: string }): { ok: true; patch?: Partial<RedSettings> } | { ok: false; error: string } {
  const criticalAt = Number(draft.criticalAt), cleared = Number(draft.clearedMinutes), hours = Number(draft.windowHours);
  if (!Number.isInteger(criticalAt) || criticalAt < 1 || criticalAt > 1000) return { ok: false, error: 'Critical from 1 to 1000 failures.' };
  if (!Number.isInteger(cleared) || cleared < 0 || cleared > 10080) return { ok: false, error: 'Keep cleared items 0 to 10080 minutes.' };
  if (!Number.isInteger(hours) || hours < 1 || hours > 720) return { ok: false, error: 'Read 1 to 720 hours back.' };
  const off = RED_SOURCES.filter((s) => draft.off.includes(s));
  const patch: Partial<RedSettings> = {
    ...(off.join() !== saved.off.join() ? { off } : {}), ...(criticalAt !== saved.criticalAt ? { criticalAt } : {}),
    ...(cleared !== saved.clearedMinutes ? { clearedMinutes: cleared } : {}), ...(hours !== saved.windowHours ? { windowHours: hours } : {}),
  };
  return Object.keys(patch).length ? { ok: true, patch } : { ok: true };
}
