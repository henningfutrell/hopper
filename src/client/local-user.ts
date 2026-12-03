// The person mapped to a local OS user on a client target (issue #3149 part 8, design.md "The acting person on a
// machine"). A client runs as one local user, and it cannot become another without root. So the machine maps each person
// to a local user (`HOPPER_CLIENT_ACTING_PERSON_MAP`), and a client takes only the calls of the people mapped to the user
// it runs as: a shared host runs one client for each local user, each joined as its own machine, and each logs the local
// user beside the person. The map is the machine's own setting, as the allow rules are (acting-person.ts).
// Imports nothing of hopper: it is one of the client's files.
import { allowed, parseAllowRules, type ActingPerson, type AllowRule } from './acting-person.ts';

/** One entry of the map: the people an allow rule names act as the local user `user`. */
export interface LocalUserEntry { rule: AllowRule; user: string }

/** The rules that judge the person who acts (act); the other rules judge the user a job's own call acts for. */
const ACTOR_SIDE: readonly AllowRule['kind'][] = ['actor', 'actor-domain', 'group', 'realm'];
/** A local user name as POSIX and Windows take it: no path, no space. */
const LOCAL_USER = /^[A-Za-z_][A-Za-z0-9._-]{0,63}\$?$/;

/** The entries `HOPPER_CLIENT_ACTING_PERSON_MAP` names: comma-separated `<rule>=<local user>`. Throws, saying what an entry must be. */
export function parseLocalUserMap(text: string | undefined): LocalUserEntry[] {
  return (text ?? '').split(',').map((e) => e.trim()).filter(Boolean).map((e) => {
    const at = e.lastIndexOf('=');
    if (at < 0) throw new Error(`HOPPER_CLIENT_ACTING_PERSON_MAP: ${JSON.stringify(e)} is not an entry: write <rule>=<local user>, the rule as in HOPPER_CLIENT_ACTING_PERSON_ALLOW`);
    const ruleText = e.slice(0, at).trim(), user = e.slice(at + 1).trim();
    let rules: AllowRule[];
    try { rules = parseAllowRules(ruleText); } catch { throw new Error(`HOPPER_CLIENT_ACTING_PERSON_MAP: ${JSON.stringify(ruleText)} is not a rule: write email:<address>, email:*@<domain>, sub:<user id>, actor:<person>, actor:*@<domain>, group:<name> or realm:<name>`); }
    if (rules.length !== 1) throw new Error(`HOPPER_CLIENT_ACTING_PERSON_MAP: ${JSON.stringify(e)} is not an entry: write <rule>=<local user>`);
    if (!LOCAL_USER.test(user)) throw new Error(`HOPPER_CLIENT_ACTING_PERSON_MAP: ${JSON.stringify(user)} is not a local user name`);
    return { rule: rules[0]!, user };
  });
}

export type LocalUserCheck = { ok: true; user?: string } | { ok: false; why: string };

/**
 * The local user a call acts as, by the first entry that names its person: for a call that names an actor, the actor
 * entries only; for a job's own call, the user entries only. With no entry of that side, the call maps to no user and
 * runs. With entries but none that matches, or a match to another user than `runsAs`, it is refused.
 */
export function localUserCheck(map: readonly LocalUserEntry[], runsAs: string, p: ActingPerson): LocalUserCheck {
  const side = map.filter((e) => ACTOR_SIDE.includes(e.rule.kind) === (p.act !== undefined));
  if (!side.length) return { ok: true };
  const who = p.act?.sub ?? p.email ?? p.sub;
  const hit = side.find((e) => allowed([e.rule], p));
  if (!hit) return { ok: false, why: `${who} maps to no local user on this machine (HOPPER_CLIENT_ACTING_PERSON_MAP)` };
  if (hit.user !== runsAs) return { ok: false, why: `${who} acts as the local user ${hit.user}, and this client runs as ${runsAs} (HOPPER_CLIENT_ACTING_PERSON_MAP)` };
  return { ok: true, user: hit.user };
}
