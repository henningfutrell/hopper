// The safe-action guard (issue #3232, design.md "UI audit loop"): which actions the UI audit loop's explorer may take on a
// target. Deny wins; anything not allowed is denied. The **destructive words** (delete, pay, send, a permission change, …)
// are always denied, and an allow list never lifts them; a target's own deny list adds to them. Allowed by default: follow
// an in-app link, click a tab or a harmless control (show more, next, expand, …), fill a search or a filter. Every other
// click, fill or submit needs the target's allow list, `<phrase>` for any verb or `<verb>:<phrase>` for one. A link off the
// target's origin is followed only to an origin its allow list names. A link is a GET, so for it a destructive word counts
// only as a whole word of its name or path (`/jobs/1/delete`, not `/posts`). The harmless defaults are a behavior catalog
// (`HARMLESS_ACTIONS`, issue #3294 part 3): a policy's `harmless` names the ones on, as the behavior taxonomy gives them. The
// destructive words are no behavior: they are the guard's floor, and no taxonomy changes them. Pure.
import type { UiElement, UiVerb } from './ui-audit-graph.ts';

/**
 * A target's own lists: phrases, lower case, as `phrase` or `verb:phrase`; and the other origins it may follow links to.
 * `harmless`: the `HARMLESS_ACTIONS` that are on (issue #3294 part 3); absent, all of them.
 */
export interface UiActionPolicy { allow: string[]; deny: string[]; allowOrigins: string[]; harmless?: readonly string[] }
export type GuardVerdict = { allowed: true } | { allowed: false; reason: string };

/** Always denied, whatever a list says: what deletes, pays, sends, publishes, changes access, or ends the session. */
export const DESTRUCTIVE_WORDS: readonly string[] = [
  'delete', 'remove', 'destroy', 'erase', 'drop', 'purge', 'wipe', 'reset', 'pay', 'purchase', 'buy', 'checkout', 'order',
  'subscribe', 'unsubscribe', 'billing', 'send', 'post', 'publish', 'invite', 'share', 'grant', 'revoke', 'permission',
  'role', 'transfer', 'archive', 'close', 'merge', 'approve', 'reject', 'decline', 'cancel', 'disable', 'enable', 'rotate',
  'install', 'uninstall', 'upload', 'deploy', 'release', 'promote', 'ban', 'block', 'logout', 'log out', 'sign out',
  'signout', 'restart', 'stop', 'kill',
];
/**
 * The harmless actions, allowed by default, as `verb:phrase`: clicks that only show more of the page (`click:tab` also
 * takes a control of role tab), and fills that only narrow what a page lists (a `fill:` entry also covers a select).
 */
export const HARMLESS_ACTIONS: readonly string[] = [
  ...['show', 'more', 'less', 'next', 'previous', 'prev', 'expand', 'collapse', 'details', 'view', 'tab', 'sort', 'filter', 'menu'].map((w) => `click:${w}`),
  ...['search', 'filter', 'query', 'find', 'sort'].map((w) => `fill:${w}`),
];
const NEVER_FILLED = new Set(['password', 'file', 'hidden', 'email', 'tel']);

/** What a control says it does: its name, and the path of its link or form action. Not its selector, which is markup. */
const textOf = (e: UiElement): string => [e.name, pathOf(e.href), pathOf(e.formAction)].filter(Boolean).join(' ').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ');
const pathOf = (url: string | undefined): string | undefined => {
  try { return url === undefined ? undefined : new URL(url, 'http://x').pathname; } catch { return url; }
};
/**
 * Whether `phrase` begins a word of `text` (so `permission` matches `permissions`, `send` does not match `ascend`); with
 * `whole`, only as whole words (a link to `/posts` is no `post`).
 */
const holds = (text: string, phrase: string, whole = false): boolean => {
  const p = phrase.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return p !== '' && ` ${text} `.includes(` ${p}${whole ? ' ' : ''}`);
};
/** The entries of a list that apply to `verb`: plain ones, and `verb:` ones without the prefix. */
const forVerb = (list: readonly string[], verb: UiVerb): string[] =>
  list.flatMap((x) => { const at = x.indexOf(':'); return at < 0 ? [x] : x.slice(0, at) === verb ? [x.slice(at + 1)] : []; });

/**
 * Whether the explorer may send a target's login form (part 9): a form on its login page that holds the password field the
 * login fills. A login is a POST no allow list names, so it has its own rule: the destructive words and the target's deny
 * list still win, and the form goes only to the target's origin or one `allowOrigins` names (a sign-in service).
 */
export function guardLoginSubmit(form: UiElement, base: string, policy: UiActionPolicy): GuardVerdict {
  if (!form.enabled) return { allowed: false, reason: 'not enabled' };
  const text = textOf(form);
  const denied = [...DESTRUCTIVE_WORDS, ...forVerb(policy.deny, 'submit')].find((w) => holds(text, w));
  if (denied) return { allowed: false, reason: `deny list: ${denied}` };
  let to: URL;
  try { to = new URL(form.formAction ?? base, base); } catch { return { allowed: false, reason: 'not a web form' }; }
  if (to.protocol !== 'http:' && to.protocol !== 'https:') return { allowed: false, reason: 'not a web form' };
  return to.origin === new URL(base).origin || policy.allowOrigins.includes(to.origin) ? { allowed: true } : { allowed: false, reason: 'off origin' };
}

export function guardAction(verb: UiVerb, e: UiElement, base: string, policy: UiActionPolicy): GuardVerdict {
  if (!e.enabled) return { allowed: false, reason: 'not enabled' };
  const text = textOf(e);
  const denied = [...DESTRUCTIVE_WORDS, ...forVerb(policy.deny, verb)].find((w) => holds(text, w, verb === 'follow'));
  if (denied) return { allowed: false, reason: `deny list: ${denied}` };
  if (verb === 'follow') {
    if (!e.href) return { allowed: false, reason: 'no link' };
    let to: URL;
    try { to = new URL(e.href, base); } catch { return { allowed: false, reason: 'not a link' }; }
    if (to.protocol !== 'http:' && to.protocol !== 'https:') return { allowed: false, reason: 'not a web link' };
    return to.origin === new URL(base).origin || policy.allowOrigins.includes(to.origin) ? { allowed: true } : { allowed: false, reason: 'off origin' };
  }
  if (verb === 'fill' && NEVER_FILLED.has((e.type ?? '').toLowerCase())) return { allowed: false, reason: `never filled: ${e.type}` };
  if (verb === 'submit' && (e.method ?? 'get').toLowerCase() !== 'get' && !forVerb(policy.allow, verb).some((w) => holds(text, w))) {
    return { allowed: false, reason: 'not allowed' };
  }
  const on = policy.harmless ?? HARMLESS_ACTIONS;
  const harmless = verb === 'click' || verb === 'fill' ? forVerb(on, verb) : verb === 'select' ? forVerb(on, 'fill') : [];
  const tab = verb === 'click' && e.role === 'tab' && harmless.includes('tab');
  return tab || [...harmless, ...forVerb(policy.allow, verb)].some((w) => holds(text, w)) ? { allowed: true } : { allowed: false, reason: 'not allowed' };
}
