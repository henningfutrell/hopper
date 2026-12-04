// The security controls (issue #3176, design.md "Security controls"). Pure. The inline checks the hopper can put between
// untrusted text or an outside tool and a privileged job — tool-less fencing of untrusted text, MCP tool pinning, MCP
// registry verification, the A2A gateway, prompt and context filters and the policy hook —, each one the user's to turn
// on or off for all their work, an org, a repository or a machine. Off when never set: a solo hopper runs jobs as it
// always did, and a control that is off changes nothing on the path it would gate.

/** The controls, in the order the docs and the UI name them. */
export const SECURITY_CONTROLS = ['fencing', 'fencingRaw', 'toolPinning', 'mcpRegistry', 'a2aGateway', 'promptFilters', 'policyHook'] as const;
export type SecurityControl = typeof SECURITY_CONTROLS[number];

/** What one scope sets: a control it names is on (true) or off (false); one it does not name is left to a wider scope. */
export type SecurityControlSet = Partial<Record<SecurityControl, boolean>>;

/** The user's security controls: kept in the database (a settings key), set through the UI session or the API. */
export interface SecurityControlsSettings {
  /** All the user's work. */
  all: SecurityControlSet;
  /** The repositories of one org: the owner part of `owner/name`, in lowercase. */
  orgs: Record<string, SecurityControlSet>;
  /** One repository, by `owner/name` in lowercase. */
  repos: Record<string, SecurityControlSet>;
  /** One machine, by its machine id. */
  machines: Record<string, SecurityControlSet>;
}

/** The setting of a user who never set one: every control off. */
export const NO_SECURITY_CONTROLS: SecurityControlsSettings = { all: {}, orgs: {}, repos: {}, machines: {} };

/** Where a control's value came from: the scope that set it, or `unset` (off, as no scope names it). */
export type SecurityControlFrom = 'unset' | 'all' | 'org' | 'repo' | 'machine';
export type EffectiveSecurityControls = Record<SecurityControl, { on: boolean; from: SecurityControlFrom }>;

/** Where a control is read: the work's repository (`owner/name`) and the machine it runs on, when known. */
export interface SecurityControlsAt { repo?: string | undefined; machine?: string | undefined }

const onlySet = (set: SecurityControlSet): SecurityControlSet => {
  const out: SecurityControlSet = {};
  for (const c of SECURITY_CONTROLS) if (typeof set[c] === 'boolean') out[c] = set[c];
  return out;
};

function normalScopes(scopes: Record<string, SecurityControlSet>, lower: boolean): Record<string, SecurityControlSet> {
  const out: Record<string, SecurityControlSet> = {};
  for (const [name, set] of Object.entries(scopes)) {
    const kept = onlySet(set);
    if (Object.keys(kept).length > 0) out[lower ? name.toLowerCase() : name] = kept;
  }
  return out;
}

/** The setting as it is kept: orgs and repositories in lowercase, only known controls, no scope that sets nothing. */
export function normalSecurityControls(s: SecurityControlsSettings): SecurityControlsSettings {
  return { all: onlySet(s.all), orgs: normalScopes(s.orgs, true), repos: normalScopes(s.repos, true), machines: normalScopes(s.machines, false) };
}

/**
 * The controls that apply to work of `at.repo` on `at.machine`: for each control the most specific scope that names it —
 * the machine, then the repository, then its org, then all the user's work —, else off. `fencingRaw` (the raw text
 * offered beside the summary) is on only while fencing is on.
 */
export function effectiveSecurityControls(s: SecurityControlsSettings, at: SecurityControlsAt): EffectiveSecurityControls {
  const repo = at.repo?.toLowerCase();
  const org = repo?.split('/')[0];
  const layers: [SecurityControlFrom, SecurityControlSet | undefined][] = [
    ['machine', at.machine === undefined ? undefined : s.machines[at.machine]],
    ['repo', repo === undefined ? undefined : s.repos[repo]],
    ['org', org === undefined ? undefined : s.orgs[org]],
    ['all', s.all],
  ];
  const out = {} as EffectiveSecurityControls;
  for (const c of SECURITY_CONTROLS) {
    const hit = layers.find(([, set]) => typeof set?.[c] === 'boolean');
    out[c] = hit ? { on: hit[1]![c]!, from: hit[0] } : { on: false, from: 'unset' };
  }
  if (!out.fencing.on) out.fencingRaw = { ...out.fencingRaw, on: false };
  return out;
}

/**
 * Whether `control` is on for a job's work: its repository on its machine. With no machine known (a job with no lane), on
 * for its repository or for any machine scope, so a check by a job's own call fails closed.
 */
export function securityControlOnForWork(s: SecurityControlsSettings, control: SecurityControl, at: SecurityControlsAt): boolean {
  if (effectiveSecurityControls(s, at)[control].on) return true;
  return at.machine === undefined && Object.keys(s.machines).some((m) => effectiveSecurityControls(s, { ...at, machine: m })[control].on);
}

/** What a change records (`security_controls.changed`): how many scopes of each kind, and the controls on in any scope. */
export function securityControlsCounts(s: SecurityControlsSettings): { orgs: number; repos: number; machines: number; on: SecurityControl[] } {
  const sets = [s.all, ...Object.values(s.orgs), ...Object.values(s.repos), ...Object.values(s.machines)];
  return {
    orgs: Object.keys(s.orgs).length, repos: Object.keys(s.repos).length, machines: Object.keys(s.machines).length,
    on: SECURITY_CONTROLS.filter((c) => sets.some((set) => set[c] === true)),
  };
}
