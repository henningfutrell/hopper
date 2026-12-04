// Repository memory (issue #2847, design.md "Repository memory"): one user's memory entries learned from a finished job's
// memory lines, offered to each job of the same repository as it starts and recorded on the job (`job.memory_offered`),
// and a person's acts on them — add, edit, approve, disable, enable, remove, and retract every entry of one job (issue
// #3174) — and on the settings record `repo-memory`. Each entry keeps its trust tier and the sign-in identity of the person
// who acted on it last. A job's entry is staged until it is promoted (issue #3174 part 2): by a person, or, with the
// approval step off, by its job's grade or passed completion review (`promoteVetted`). No I/O but the user's store.
import { maskGitHubTokens } from '../secrets/mask.ts';
import {
  MEMORY_REPO_MAX, REPO_MEMORY, memoryEntryProblem, memoryFor, memoryLinesOf, memoryOffer, memoryPromotes, memoryRepoOf,
  memoryShortId, memorySettingsOf, memorySettingsProblem, memoryText, memoryUntrustedJob, sameMemory,
  type MemoryEntry, type MemoryIdentity, type MemoryKind, type MemorySettings, type MemoryTrust, type MemoryVetting, type RepoMemoryView,
} from '../domain/repo-memory.ts';
import { memoryJobLearns, memoryKindsText, memoryLayerExpired, memoryLayersFor } from '../domain/memory-layers.ts';
import {
  memoryPlace, memoryScopeOf, memorySettingsRepo, memoryStoreKeyOf, memoryStoreOf, memoryStoresFor, memoryWriteStore, type MemoryReader,
} from '../domain/memory-stores.ts';
import { peerInput } from '../domain/a2a-gateway.ts';
import { filterText, promptFiltersOn } from '../domain/prompt-filters.ts';
import { securityControlOnForWork } from '../domain/security-controls.ts';
import type { UserStore } from '../domain/store.ts';
import type { Job } from '../domain/types.ts';

type Store = Pick<UserStore, 'memoryEntries' | 'events' | 'config' | 'tx'>;
/** A store a job learns into: its security controls too (the prompt filters, issue #3176 part 11). */
export type LearnStore = Store & Pick<UserStore, 'settings'>;

/**
 * Who job `job` reads and writes memory as (issue #3174 part 6): a job of a repository, else none. A conductor's turn reads
 * and writes as its conductor through the conductor's runs (src/conductors/memory.ts), not here.
 */
function readerOf(job: Pick<Job, 'source'>): { repo: string; name: string } | undefined {
  const repo = memoryRepoOf(job.source?.repo);
  return repo ? { repo, name: job.source!.repo! } : undefined;
}

/** Where entry `e` is, as its events say it (issue #3174 part 6). */
const whereOf = (e: Pick<MemoryEntry, 'repo' | 'store'>) => (e.store ? { store: e.store } : { repo: e.repo! });
/** Where the entries of one act are: the repositories', and the other stores'. */
const wheresOf = (es: readonly MemoryEntry[]) => {
  const stores = [...new Set(es.map((e) => e.store).filter((k): k is string => k !== undefined))].sort();
  return { repos: [...new Set(es.map((e) => e.repo).filter((k): k is string => k !== undefined))].sort(), ...(stores.length ? { stores } : {}) };
};
const NO_STORE = 'is no memory store: write owner/name, org:<owner>, global, conductor:<id> or private:<name>';

/** The settings as stored, with their defaults. */
export const readMemorySettings = (store: Pick<UserStore, 'config'>): MemorySettings => memorySettingsOf(store.config.read(REPO_MEMORY));

const summaryOf = (result: unknown): string | undefined => {
  if (typeof result === 'string') return result;
  const s = typeof result === 'object' && result !== null ? (result as { summary?: unknown }).summary : undefined;
  return typeof s === 'string' ? s : undefined;
};

/**
 * What finished job `job` learned: the memory lines of its final message (`result`, or its `summary`). A new entry is
 * staged (`proposed`, issue #3174 part 2) until a person, or a vetting of its job (`promoteVetted`), promotes it; one of a
 * job that handled untrusted input is marked so, for a person only. One the repository has already is learned again —
 * more confident, its age renewed — unless a person disabled or retracted it, or the job handled untrusted input. A wrong
 * line flags an approved or proposed entry of the same repository. A line of a layer that is off for the repository, or
 * a preference (a person's), is not kept (issue #3174 part 4). Nothing for a job of no repository, or of one with memory off,
 * nor, with `retractOnQuarantine` on, for a job that ends quarantined (issue #3174 part 5): it adds and flags no entry.
 * With the `promptFilters` security control on (issue #3176 part 11), a line the prompt filters hit is not kept either.
 */
export function learnFromJob(store: LearnStore, job: Pick<Job, 'id' | 'source' | 'stamp' | 'notes'>, result: unknown, at: string, newId: () => string): void {
  const reader = readerOf(job);
  const text = summaryOf(result);
  if (reader && text !== undefined) learnInto(store, memoryWriteStore(reader), job, text, at, newId);
}

/**
 * What job `job` learned from `text` into the store `own`, the only store it writes (issue #3174 part 6): its repository's,
 * or its conductor's own (issue #3177 part 6, src/conductors/memory.ts), as `learnFromJob` says.
 */
export function learnInto(store: LearnStore, own: string, job: Pick<Job, 'id' | 'source' | 'stamp' | 'notes'>, text: string, at: string, newId: () => string): void {
  const repo = memorySettingsRepo(own);
  const setting = memoryFor(readMemorySettings(store), repo);
  if (!setting.on || (job.stamp?.level === 'quarantined' && readMemorySettings(store).retractOnQuarantine)) return;
  const layers = memoryLayersFor(readMemorySettings(store), repo);
  const read = memoryLinesOf(maskGitHubTokens(text)).filter((l) => !('learned' in l) || memoryJobLearns(l.learned.kind, layers));
  const lines = promptFiltersOn(store.settings.getSecurityControls(), job.source?.repo) ? filterMemoryLines(store, own, job.id, read) : read;
  if (lines.length === 0) return;
  const untrusted = memoryUntrustedJob(job) || (peerInput(job) && securityControlOnForWork(store.settings.getSecurityControls(), 'a2aGateway', { repo: job.source?.repo }));
  const identity = jobIdentityOf(store, job);
  store.tx(() => {
    const kept = store.memoryEntries.list(own);
    for (const line of lines) {
      if ('wrong' in line) {
        const e = kept.find((k) => memoryShortId(k.id) === line.wrong.id && (k.state === 'approved' || k.state === 'proposed'));
        if (!e) continue;
        const flagged: MemoryEntry = { ...e, state: 'flagged', flag: { jobId: job.id, reason: line.wrong.reason, at }, by: `job ${job.id}` };
        store.memoryEntries.put(flagged);
        Object.assign(e, flagged);
        store.events.append({ type: 'repo_memory.flagged', jobId: job.id, data: { entry: e.id, ...whereOf(e), reason: line.wrong.reason } });
        continue;
      }
      const candidate = { ...memoryPlace(own), ...line.learned };
      const same = kept.find((k) => sameMemory(k, candidate));
      if (same) {
        if (untrusted || same.state === 'disabled' || same.state === 'flagged' || same.state === 'retracted') continue;
        const confidence = same.confidence >= 0.9 ? same.confidence : Math.min(0.9, Math.round((same.confidence + 0.1) * 10) / 10);
        const again: MemoryEntry = { ...same, confidence, updatedAt: at };
        store.memoryEntries.put(again);
        Object.assign(same, again);
        store.events.append({ type: 'repo_memory.learned', jobId: job.id, data: learnedData(again, true) });
        if (same.state === 'proposed') Object.assign(same, introspect(store, same, at) ?? {});
        continue;
      }
      if (kept.length >= MEMORY_REPO_MAX) continue;
      const e: MemoryEntry = {
        id: newId(), ...candidate, state: 'proposed', confidence: 0.5, sourceJobId: job.id, trust: 'job',
        ...(untrusted ? { untrustedInput: true as const } : {}), ...(identity ? { jobIdentity: identity } : {}), createdAt: at, updatedAt: at, by: `job ${job.id}`,
      };
      store.memoryEntries.put(e);
      kept.push(e);
      store.events.append({ type: 'repo_memory.learned', jobId: job.id, data: learnedData(e, false) });
    }
  });
}

/**
 * The prompt filters on what enters shared memory (issue #3176 part 11, design.md "Prompt filters on shared memory"): each
 * learned line of `lines` that a filter hits is left out, recorded as `repo_memory.filtered` with its filters, never its
 * text. A line that names a wrong entry only flags it, and its reason is offered to no job, so it passes.
 */
function filterMemoryLines<L extends ReturnType<typeof memoryLinesOf>[number]>(store: Store, own: string, jobId: string, lines: readonly L[]): L[] {
  return lines.filter((line) => {
    if (!('learned' in line)) return true;
    const { hits } = filterText(line.learned.text);
    if (hits.length === 0) return true;
    const { kind, area } = line.learned;
    store.events.append({ type: 'repo_memory.filtered', jobId, data: { ...memoryPlace(own), kind, ...(area ? { area } : {}), filters: hits } });
    return false;
  });
}

/**
 * The sign-in identity of the person whose approval of its request card started job `job` (issue #3174 part 8): the newest
 * `source.request_approved` of its item that names one. Undefined for a job of a trusted origin.
 */
function jobIdentityOf(store: Pick<Store, 'events'>, job: Pick<Job, 'source'>): MemoryIdentity | undefined {
  const key = job.source?.key;
  if (!key || job.source?.origin !== 'approved') return undefined;
  const approval = store.events.between(['source.request_approved'], EPOCH).findLast((e) => e.data.key === key && e.data.identity !== undefined);
  return approval?.data.identity as MemoryIdentity | undefined;
}
const EPOCH = '1970-01-01T00:00:00.000Z';

/**
 * The introspection (issue #3174 part 8): as a job learns staged entry `e` again, count the later jobs that learned it again
 * on their own (`repo_memory.learned` with `again`, none the job that learned it first); at the settings'
 * `promoteCorroborations` or more, and as `memoryPromotes` allows, `e` is promoted, `by` `introspection`, recorded as one
 * `repo_memory.promoted`. In the caller's transaction; answers the entry promoted, or undefined.
 */
function introspect(store: Store, e: MemoryEntry, at: string): MemoryEntry | undefined {
  const settings = readMemorySettings(store);
  if (settings.promoteCorroborations === 0) return undefined;
  const jobs = new Set(store.events.between(['repo_memory.learned'], e.createdAt)
    .filter((x) => x.data.entry === e.id && x.data.again === true && x.jobId !== undefined && x.jobId !== e.sourceJobId).map((x) => x.jobId)).size;
  const vetting = { by: 'introspection' as const, jobs };
  if (!memoryPromotes(e, settings, vetting)) return undefined;
  const next: MemoryEntry = { ...e, state: 'approved', trust: 'reviewed', updatedAt: at, by: 'introspection', promotion: { ...vetting, at } };
  store.memoryEntries.put(next);
  store.events.append({ type: 'repo_memory.promoted', jobId: e.sourceJobId, data: { job: e.sourceJobId, entries: [e.id], ...wheresOf([next]), ...vetting } });
  return next;
}

/**
 * Promote the staged entries of each vetted job (issue #3174 part 2) that `memoryPromotes` allows: approved, `reviewed`,
 * with the `promotion` that did it, recorded as one `repo_memory.promoted` per job. The grade pass and the completion
 * review pass call it, in their own transaction. Answers the entries it promoted.
 */
export function promoteVetted(store: Store, vetted: readonly ({ jobId: string } & MemoryVetting)[], at: string): MemoryEntry[] {
  if (vetted.length === 0) return [];
  const byJob = new Map(vetted.map((v) => [v.jobId, v]));
  const staged = store.memoryEntries.list().filter((e) => e.state === 'proposed' && e.sourceJobId !== undefined && byJob.has(e.sourceJobId));
  if (staged.length === 0) return [];
  const settings = readMemorySettings(store);
  const out: MemoryEntry[] = [];
  for (const [jobId, { jobId: _j, ...vetting }] of byJob) {
    const promoted = staged.filter((e) => e.sourceJobId === jobId && memoryPromotes(e, settings, vetting)).map((e) => {
      const next: MemoryEntry = { ...e, state: 'approved', trust: 'reviewed', updatedAt: at, by: vetting.by, promotion: { ...vetting, at } };
      store.memoryEntries.put(next);
      return next;
    });
    if (promoted.length === 0) continue;
    store.events.append({ type: 'repo_memory.promoted', jobId, data: { job: jobId, entries: promoted.map((e) => e.id), ...wheresOf(promoted), ...vetting } });
    out.push(...promoted);
  }
  return out;
}

const learnedData = (e: MemoryEntry, again: boolean) =>
  ({ entry: e.id, ...whereOf(e), kind: e.kind, ...(e.area ? { area: e.area } : {}), text: e.text, state: e.state, confidence: e.confidence, again });

/**
 * What job `job` is told of the memory it may read as it starts, '' for a job of no repository, or one with memory off. It
 * reads only the memory stores it is authorized for (issue #3174 part 6, `memoryStoresFor`): its repository's, its org's,
 * the global store and the private stores whose readers name it. A conductor's turn is told its own (src/conductors/memory.ts).
 * The entries it is offered are recorded on its timeline as `job.memory_offered`, again only when they changed since its
 * last start.
 */
export function offerMemory(store: Store, job: Pick<Job, 'id' | 'source'>, now: Date): string {
  const reader = readerOf(job);
  if (!reader) return '';
  const settings = readMemorySettings(store);
  const setting = memoryFor(settings, reader.repo);
  if (!setting.on) return '';
  const { stores, offer } = storesOffer(store, settings, { repo: reader.repo }, now);
  recordOffer(store, job.id, { repo: reader.repo, stores }, offer);
  return memoryText(reader.name, offer, setting.approval) + memoryKindsText(memoryLayersFor(settings, reader.repo));
}

/** The stores `reader` reads (`memoryStoresFor`) and the entries of them it is offered (`memoryOffer`). */
export function storesOffer(store: Pick<Store, 'memoryEntries'>, settings: MemorySettings, reader: MemoryReader, now: Date): { stores: string[]; offer: { entries: MemoryEntry[]; left: number } } {
  const stores = memoryStoresFor(settings.stores, reader);
  return { stores, offer: memoryOffer(stores.flatMap((k) => store.memoryEntries.list(k)), settings, now, 'repo' in reader ? reader.repo : '') };
}

/**
 * Record the entries job `jobId` is offered as `job.memory_offered`, only when they changed since its last start. `where`:
 * its repository or its conductor, and the stores it read.
 */
export function recordOffer(store: Pick<Store, 'events'>, jobId: string, where: ({ repo: string } | { conductor: string }) & { stores: string[] }, offer: { entries: MemoryEntry[]; left: number }): void {
  const ids = offer.entries.map((e) => e.id);
  const last = store.events.recent(1, ['job.memory_offered'], jobId)[0]?.data as { entries?: string[]; left?: number } | undefined;
  if (last === undefined ? ids.length > 0 : (last.entries ?? []).join() !== ids.join() || (last.left ?? 0) !== offer.left) {
    store.events.append({ type: 'job.memory_offered', jobId, data: { ...where, entries: ids, left: offer.left } });
  }
}

/**
 * GET /api/repo-memory: the entries of memory store `store` — a repository's store is its `owner/name` (issue #3174 part 6)
 * — (else of every store), only those job `job` learned when it is named (issue #3174), newest change first, and the settings.
 */
export function memoryView(store: Pick<UserStore, 'memoryEntries' | 'config'>, key: string | undefined, now: Date, job?: string): RepoMemoryView {
  const settings = readMemorySettings(store);
  const entries = store.memoryEntries.list(key?.trim().toLowerCase()).filter((e) => job === undefined || e.sourceJobId === job)
    .map((e) => ({ ...e, shortId: memoryShortId(e.id), expired: memoryLayerExpired(e, memoryLayersFor(settings, memorySettingsRepo(memoryStoreOf(e))), now) }));
  return { entries, settings, layers: memoryLayersFor(settings, ''), version: store.config.version(REPO_MEMORY) };
}

/**
 * In the caller's transaction: every entry job `jobId` learned that is not retracted yet is `retracted` (issue #3174), as
 * `by`, recorded as one `repo_memory.retracted` — also with none left, unless `ifAny`. `actedOn` marks each as changed by
 * a person, with the identity they signed in as. Answers the entries it retracted.
 */
export function retractJobMemory(store: Store, jobId: string, by: string, at: string, why?: string, actedOn = ({ actingIdentity: _a, ...e }: MemoryEntry): MemoryEntry => ({ ...e, by }), ifAny = false): MemoryEntry[] {
  const reason = why?.trim() || undefined;
  const retracted = store.memoryEntries.list().filter((e) => e.sourceJobId === jobId && e.state !== 'retracted').map((e) => {
    const next: MemoryEntry = { ...actedOn(e), state: 'retracted', retraction: { jobId, by, at, ...(reason ? { reason } : {}) } };
    store.memoryEntries.put(next);
    return next;
  });
  if (retracted.length > 0 || !ifAny) store.events.append({ type: 'repo_memory.retracted', jobId, data: { job: jobId, entries: retracted.map((e) => e.id), ...wheresOf(retracted), by, ...(reason ? { reason } : {}) } });
  return retracted;
}

/** Why a quarantine retracted its job's entries (issue #3174 part 5). */
export const QUARANTINE_RETRACTION = 'its job was quarantined';

/**
 * Issue #3174 part 5: a quarantine (`job.quarantined`) of a job retracts every entry it learned, `by` the quarantine and
 * who did it, while the settings' `retractOnQuarantine` is on; it records nothing for a job with no entry left. In its
 * own transaction.
 */
export function retractOnQuarantine(store: Store, jobId: string, by: string, at: string): MemoryEntry[] {
  if (!readMemorySettings(store).retractOnQuarantine) return [];
  return store.tx(() => retractJobMemory(store, jobId, by, at, QUARANTINE_RETRACTION, undefined, true));
}

/** Who retracts a culprit's entries, and why (issue #3174 part 8). */
export const CULPRIT_RETRACTER = 'landing batch culprit';
export const CULPRIT_RETRACTION = 'its pull request was a landing batch\'s culprit';

/**
 * Issue #3174 part 8: each of `jobIds` — a job whose merged pull request a landing batch found the culprit of, so reverted it
 * or filed a fix issue for it — has every entry it learned retracted, promoted or not, while the settings'
 * `retractOnCulprit` is on; recorded only for a job with an entry left. In the caller's transaction (the grade pass's).
 */
export function retractCulprits(store: Store, jobIds: readonly string[], at: string): MemoryEntry[] {
  if (jobIds.length === 0 || !readMemorySettings(store).retractOnCulprit) return [];
  return jobIds.flatMap((jobId) => retractJobMemory(store, jobId, CULPRIT_RETRACTER, at, CULPRIT_RETRACTION, undefined, true));
}

/** A person's act on the entries. */
export type MemoryAct =
  | { action: 'add'; repo?: string; store?: string; kind: MemoryKind; area?: string; text: string }
  | { action: 'edit'; id: string; kind?: MemoryKind; area?: string | null; text?: string; store?: string }
  | { action: 'approve' | 'disable' | 'enable' | 'remove'; id: string }
  | { action: 'retract'; jobId: string; reason?: string };

export type MemoryActResult = { entry: MemoryEntry } | { removed: true } | { retracted: MemoryEntry[] } | { status: 400 | 404 | 409; no: string };

/** An entry found by its id or its short id. */
const entryOf = (store: Store, id: string): MemoryEntry | undefined =>
  store.memoryEntries.get(id) ?? (/^[0-9a-f]{8}$/.test(id) ? store.memoryEntries.list().filter((e) => memoryShortId(e.id) === id) : []).at(0);

/** A job's entry a person approved or edited is reviewed; a person's stays a person's. */
const reviewed = (e: MemoryEntry): MemoryTrust => (e.trust === 'person' ? 'person' : 'reviewed');

/**
 * Do `act` as `by`, signed in as `identity`, recorded as `repo_memory.changed`. A person's entry is approved at once, with
 * confidence 1. An edit, an approval or an enable renews its age; an approval or an edit clears a flag and makes a job's
 * entry reviewed. A retraction (issue #3174) takes every entry job `jobId` learned out of use, approved or not, recorded
 * as one `repo_memory.retracted`; a retracted entry is not approved, enabled, disabled or edited again. The next job of
 * the repository gets it.
 */
export function actOnMemory(store: Store, act: MemoryAct, by: string, at: string, newId: () => string, identity?: MemoryIdentity): MemoryActResult {
  return store.tx((): MemoryActResult => {
    const changed = (e: MemoryEntry, change: string): MemoryActResult => {
      store.events.append({ type: 'repo_memory.changed', data: { entry: e.id, ...whereOf(e), change, by } });
      return change === 'removed' ? { removed: true } : { entry: e };
    };
    /** `e` as `by` changed it last: the identity it signed in as, or none. */
    const actedOn = (e: MemoryEntry): MemoryEntry => {
      const { actingIdentity: _a, ...rest } = e;
      return { ...rest, by, ...(identity ? { actingIdentity: identity } : {}) };
    };
    if (act.action === 'retract') return { retracted: retractJobMemory(store, act.jobId, by, at, act.reason, actedOn) };
    if (act.action === 'add') {
      const area = act.area?.replace(/\/+$/, '') || undefined;
      const named = act.store ?? act.repo ?? '';
      const key = (act.store === undefined) === (act.repo === undefined) ? undefined : memoryStoreKeyOf(named);
      if (key === undefined || (act.repo !== undefined && memoryScopeOf(key) !== 'repo')) return { status: 400, no: act.store !== undefined && act.repo !== undefined ? 'name a repository or a store, not both' : act.repo !== undefined ? `${act.repo} is no repository: write owner/name` : `${named} ${NO_STORE}` };
      const problem = memoryEntryProblem({ kind: act.kind, ...(area ? { area } : {}), text: act.text });
      if (problem) return { status: 400, no: problem };
      const kept = store.memoryEntries.list(key);
      const candidate = { ...memoryPlace(key), kind: act.kind, ...(area ? { area } : {}), text: act.text.trim() };
      if (kept.some((k) => sameMemory(k, candidate))) return { status: 409, no: `${key} has this entry already` };
      if (kept.length >= MEMORY_REPO_MAX) return { status: 409, no: `${key} keeps at most ${MEMORY_REPO_MAX} entries: remove one first` };
      const e: MemoryEntry = actedOn({ id: newId(), ...candidate, state: 'approved', confidence: 1, trust: 'person', createdAt: at, updatedAt: at, by });
      store.memoryEntries.put(e);
      return changed(e, 'added');
    }
    const e = entryOf(store, act.id);
    if (!e) return { status: 404, no: `no memory entry ${act.id}` };
    if (act.action === 'remove') {
      store.memoryEntries.remove(e.id);
      return changed(e, 'removed');
    }
    if (e.state === 'retracted') return { status: 409, no: `memory entry ${memoryShortId(e.id)} is retracted: add it anew` };
    if (act.action === 'edit') {
      const area = act.area === null ? undefined : act.area === undefined ? e.area : act.area.replace(/\/+$/, '') || undefined;
      const key = act.store === undefined ? memoryStoreOf(e) : memoryStoreKeyOf(act.store);
      if (key === undefined) return { status: 400, no: `${act.store} ${NO_STORE}` };
      const next = { kind: act.kind ?? e.kind, ...(area ? { area } : {}), text: act.text?.trim() ?? e.text, ...memoryPlace(key) };
      const problem = memoryEntryProblem(next);
      if (problem) return { status: 400, no: problem };
      if (key !== memoryStoreOf(e)) {
        const there = store.memoryEntries.list(key);
        if (there.some((k) => sameMemory(k, next))) return { status: 409, no: `${key} has this entry already` };
        if (there.length >= MEMORY_REPO_MAX) return { status: 409, no: `${key} keeps at most ${MEMORY_REPO_MAX} entries: remove one first` };
      }
      const { area: _area, flag: _flag, repo: _repo, store: _store, ...rest } = e;
      const edited: MemoryEntry = actedOn({ ...rest, ...next, state: e.state === 'flagged' ? 'approved' : e.state, trust: reviewed(e), updatedAt: at, by });
      store.memoryEntries.put(edited);
      return changed(edited, 'edited');
    }
    if (act.action === 'disable') {
      if (e.state === 'disabled') return { status: 409, no: `memory entry ${memoryShortId(e.id)} is disabled already` };
      const next: MemoryEntry = actedOn({ ...e, state: 'disabled' });
      store.memoryEntries.put(next);
      return changed(next, 'disabled');
    }
    if (act.action === 'enable' && e.state !== 'disabled') return { status: 409, no: `memory entry ${memoryShortId(e.id)} is not disabled` };
    const { flag: _flag, ...rest } = e;
    const next: MemoryEntry = actedOn({ ...rest, state: 'approved', updatedAt: at, ...(act.action === 'approve' ? { trust: reviewed(e) } : {}) });
    store.memoryEntries.put(next);
    return changed(next, act.action === 'enable' ? 'enabled' : 'approved');
  });
}

export type MemorySettingsEdit = { ok: true; settings: MemorySettings; version: string } | { ok: false; code: 'invalid' | 'conflict'; error: string };

/** Replace the settings record with `settings` if it is still at `version`. */
export function writeMemorySettings(store: Pick<UserStore, 'config'>, settings: unknown, version: string): MemorySettingsEdit {
  const problem = memorySettingsProblem(settings);
  if (problem) return { ok: false, code: 'invalid', error: problem };
  if (!store.config.write(REPO_MEMORY, settings, version)) return { ok: false, code: 'conflict', error: 'the repository memory settings changed since they were read; reload and edit again' };
  return { ok: true, settings: readMemorySettings(store), version: store.config.version(REPO_MEMORY) };
}
