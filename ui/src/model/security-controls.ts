// The security controls and the MCP registry as the UI shows them (issue #3176 part 20), in Settings → Security controls:
// the controls for all the user's work as switches, and each scope of its own — an org, a repository or a machine — as a
// text line: `repo octo/tools on:fencing off:toolPinning`. The registry's servers as one JSON object, and the server
// names each scope allows as a text line: `all docs`, `org octo docs search`, `repo octo/tools` (no server). Pure.
import type { McpPinCandidate } from '../../../src/domain/mcp-pin-candidates.ts';
import { mcpEnvProblem } from '../../../src/domain/mcp-env.ts';
import type { IndexRefreshView } from '../../../src/domain/index-refresh.ts';
import type { McpCheck, McpHealthView } from '../../../src/domain/mcp-health.ts';
import type { McpPreset } from '../../../src/domain/mcp-presets.ts';
import type { McpRegistrySettings, McpServer } from '../../../src/domain/mcp-registry.ts';
import { SECURITY_CONTROLS, type EffectiveSecurityControls, type SecurityControl, type SecurityControlSet, type SecurityControlsSettings } from '../../../src/domain/security-controls.ts';

/** `GET /api/security-controls` and the answer of its POST. */
export interface SecurityControlsView { controls: SecurityControlsSettings; effective: EffectiveSecurityControls }

/** A server's secret as the hopper shows it: never its value. */
export interface McpSecretView { set: boolean; setBy?: string; setAt?: string; last4?: string }

/** `GET /api/mcp-registry` and the answer of its POSTs. */
export interface McpRegistryView {
  registry: McpRegistrySettings;
  allowed: { servers: string[]; from: string };
  secrets: Record<string, Record<string, McpSecretView>>;
  /** Ready definitions a person fills in (issue #3456); a hopper from before has none. */
  presets?: McpPreset[];
  /** The servers' last checks and their settings (issue #3456 part 3); a hopper from before has none. */
  health?: McpHealthView;
  /** The refreshes of the shared indexes (issue #3456 part 4); a hopper from before has none. */
  refreshes?: IndexRefreshView[];
  problem?: string;
}

export type { IndexRefreshView, McpHealthView, McpPinCandidate, McpPreset };

/** A server's last check in one line. */
export const checkLine = (c: McpCheck): string =>
  (c.state === 'reachable' ? `reachable, ${c.tools?.length === 1 ? '1 tool' : `${c.tools?.length ?? 0} tools`}` : `${c.state === 'failing' ? 'failing' : 'not checked'}: ${c.why ?? 'no reason'}`);

/** An index refresh's state in one line: the indexed commit, the landing branch and the newest run. */
export function refreshLine(r: IndexRefreshView): string {
  const short = (c: string) => c.slice(0, 7), run = r.lastRun;
  const index = r.indexed ? `indexed at ${short(r.indexed.commit)}` : 'not indexed by the hopper yet';
  const landing = !r.landing ? '' : 'problem' in r.landing ? `, the landing branch cannot be read: ${r.landing.problem}` : r.stale ? `, stale: the landing branch is at ${short(r.landing.commit)}` : ', up to date';
  const last = !run ? '' : run.endedAt === undefined ? '; a refresh runs now' : run.outcome === 'succeeded' ? '' : `; the last refresh ${run.outcome}: ${run.problem ?? `exit code ${run.exit}`}`;
  return `${index}${landing}${last}`;
}

/** Whether `v` is that answer: a fake answers `{}` for a route it does not know. */
export const isSecurityControlsView = (v: unknown): v is SecurityControlsView =>
  typeof v === 'object' && v !== null && typeof (v as SecurityControlsView).controls?.repos === 'object' && typeof (v as SecurityControlsView).effective?.fencing === 'object';

export const isMcpRegistryView = (v: unknown): v is McpRegistryView =>
  typeof v === 'object' && v !== null && typeof (v as McpRegistryView).registry?.servers === 'object' && Array.isArray((v as McpRegistryView).allowed?.servers);

/** Each control's name and what it does, for a person, in the order the docs name them. */
export const SECURITY_CONTROL_TEXT: Record<SecurityControl, { label: string; text: string }> = {
  fencing: { label: 'tool-less fencing', text: 'A step with no tools summarizes untrusted issue text, comments and Signals before a privileged job reads them. The job gets the summary.' },
  fencingRaw: { label: 'raw text beside the summary', text: 'The fenced job is also offered the raw text. Only with fencing.' },
  toolPinning: { label: 'MCP tool pinning', text: 'An MCP tool whose schema or description no longer matches its pin is left out and its calls are refused.' },
  mcpRegistry: { label: 'MCP registry verification', text: 'A job gets only the MCP servers the registry below allows for its work, and no other.' },
  a2aGateway: { label: 'A2A gateway', text: 'A job\'s message, park or pick-up of another job carries a provenance tag, and a job of a lower trust level cannot reach one of a higher level.' },
  promptFilters: { label: 'prompt and context filters', text: 'Filters hold untrusted text, and changes to instruction files and to the repository memory, that look like an injected instruction.' },
  policyHook: { label: 'policy hook', text: 'A policy plugin (Settings → Plugins, Policies) decides permit or forbid at the A2A and MCP relay points. With none, every such act is forbidden.' },
};

export const SECURITY_CONTROLS_NOTE = 'Each control is off until you turn it on. A control that is off changes nothing on the path it would gate. For each control the most specific scope that names it wins: the machine, then the repository, then its org, then all the work. A change applies at the next use, with no restart.';

const SCOPE_WORDS = { org: 'orgs', repo: 'repos', machine: 'machines' } as const;
type ScopeWord = keyof typeof SCOPE_WORDS;
type Scopes = Pick<SecurityControlsSettings, 'orgs' | 'repos' | 'machines'>;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ORG = /^[A-Za-z0-9_.-]+$/;
const MACHINE = /^[A-Za-z0-9_.:@-]{1,128}$/;
const SERVER = /^[A-Za-z0-9_-]{1,64}$/;

const sorted = <T>(r: Record<string, T>): [string, T][] => Object.entries(r).sort(([a], [b]) => a.localeCompare(b));

/** One scope's set as the words after its name. */
const setWords = (set: SecurityControlSet): string =>
  SECURITY_CONTROLS.flatMap((c) => (set[c] === undefined ? [] : [`${set[c] ? 'on' : 'off'}:${c}`])).join(' ');

/** The scopes of their own as text, a line each: orgs, then repositories, then machines. */
export function formatControlScopes(s: SecurityControlsSettings): string {
  return (['org', 'repo', 'machine'] as const).flatMap((w) => sorted(s[SCOPE_WORDS[w]]).map(([name, set]) => `${w} ${name} ${setWords(set)}`)).join('\n');
}

/** The scope word and name of a line, or why not. */
function scopeOf(word: string | undefined, name: string | undefined, also: string[]): { word: ScopeWord; name: string } | { why: string } {
  if (!word || !(word in SCOPE_WORDS) || !name) return { why: `start with ${[...also, 'org', 'repo or machine'].join(', ')}${also.length ? '' : ', then its name'}` };
  if (word === 'repo' && !REPO.test(name)) return { why: 'a repository is owner/name' };
  if (word === 'org' && !ORG.test(name)) return { why: 'an org is the owner part of owner/name' };
  if (word === 'machine' && !MACHINE.test(name)) return { why: 'a machine is its machine id' };
  return { word: word as ScopeWord, name };
}

/** The text's scopes, or the first line it cannot read and why. */
export function parseControlScopes(text: string): Scopes | { error: string } {
  const out: Scopes = { orgs: {}, repos: {}, machines: {} };
  for (const [i, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [word, name, ...rest] = line.split(/\s+/);
    const bad = (why: string) => ({ error: `Line ${i + 1}: ${why}` });
    const scope = scopeOf(word, name, []);
    if ('why' in scope) return bad(scope.why);
    const set: SecurityControlSet = {};
    for (const w of rest) {
      const m = /^(on|off):(\w+)$/.exec(w);
      if (!m || !(SECURITY_CONTROLS as readonly string[]).includes(m[2]!)) return bad(`"${w}" is not on:<control> or off:<control>; the controls are ${SECURITY_CONTROLS.join(', ')}`);
      set[m[2] as SecurityControl] = m[1] === 'on';
    }
    if (Object.keys(set).length === 0) return bad('name at least one control, as on:<control> or off:<control>');
    out[SCOPE_WORDS[scope.word]][scope.word === 'machine' ? scope.name : scope.name.toLowerCase()] = set;
  }
  return out;
}

/** What applies to all the work, in one line. */
export function controlsSummary(e: EffectiveSecurityControls): string {
  const on = SECURITY_CONTROLS.filter((c) => e[c].on);
  return on.length === 0 ? 'Every control is off for all the work. A scope below can turn one on.' : `On for all the work: ${on.map((c) => SECURITY_CONTROL_TEXT[c].label).join(', ')}.`;
}

type Lists = Pick<McpRegistrySettings, 'all' | 'orgs' | 'repos' | 'machines'>;

/** The registry's lists as text, a line each: all, then orgs, repositories and machines. */
export function formatServerLists(r: McpRegistrySettings): string {
  const line = (head: string, names: string[]) => [head, ...names].join(' ');
  const lines = r.all === undefined ? [] : [line('all', r.all)];
  for (const w of ['org', 'repo', 'machine'] as const) for (const [name, list] of sorted(r[SCOPE_WORDS[w]])) lines.push(line(`${w} ${name}`, list));
  return lines.join('\n');
}

/** The text's lists, or the first line it cannot read and why. A scope with no name after it allows no server. */
export function parseServerLists(text: string): Lists | { error: string } {
  const out: Lists = { orgs: {}, repos: {}, machines: {} };
  for (const [i, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const words = line.split(/\s+/);
    const bad = (why: string) => ({ error: `Line ${i + 1}: ${why}` });
    const isAll = words[0] === 'all';
    const names = words.slice(isAll ? 1 : 2);
    const wrong = names.find((n) => !SERVER.test(n));
    if (isAll) {
      if (out.all !== undefined) return bad('all is named twice');
    } else {
      const scope = scopeOf(words[0], words[1], ['all']);
      if ('why' in scope) return bad(scope.why);
    }
    if (wrong) return bad(`"${wrong}" is no server name: 1 to 64 letters, digits, _ or -`);
    if (isAll) out.all = names;
    else out[SCOPE_WORDS[words[0] as ScopeWord]][words[0] === 'machine' ? words[1]! : words[1]!.toLowerCase()] = names;
  }
  return out;
}

/** The servers as the text an admin edits. */
export const serversText = (servers: Record<string, McpServer>): string => (Object.keys(servers).length === 0 ? '' : JSON.stringify(servers, null, 2));

/** The text's servers, or why not. The hopper checks each definition when it saves them. */
export function parseServers(text: string): { servers: Record<string, McpServer> } | { error: string } {
  if (!text.trim()) return { servers: {} };
  let v: unknown;
  try { v = JSON.parse(text); } catch (e) { return { error: `The servers are not JSON: ${(e as Error).message}` }; }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return { error: 'The servers are one JSON object: a name → its definition' };
  const servers = v as Record<string, McpServer>;
  // A variable a preset leaves empty is said here, before the hopper refuses it; every other check is the hopper's.
  for (const [name, s] of Object.entries(servers)) {
    const env = s?.type === 'stdio' ? s.env : undefined;
    const whole = env && typeof env === 'object' && Object.values(env).every((x) => typeof x === 'object' && x !== null);
    const problem = whole ? mcpEnvProblem(env) : undefined;
    if (problem) return { error: `Server ${name}: ${problem}` };
  }
  return { servers };
}

/** The servers' text with a preset's added; undefined when its name is taken or the text is no JSON object. */
export function withPreset(text: string, p: McpPreset): string | undefined {
  let v: unknown;
  try { v = text.trim() ? JSON.parse(text) : {}; } catch { return undefined; }
  if (typeof v !== 'object' || v === null || Array.isArray(v) || Object.hasOwn(v, p.name)) return undefined;
  return JSON.stringify({ ...v, [p.name]: p.server }, null, 2);
}

/** A server's secret in one line: never its value. */
export const secretLine = (s: McpSecretView): string =>
  s.set ? `Set (…${s.last4 ?? '????'})${s.setBy ? `, by ${s.setBy}` : ''}${s.setAt ? ` on ${s.setAt.slice(0, 10)}` : ''}.` : 'Not set: the relay sends no value.';
