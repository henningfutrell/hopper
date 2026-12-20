// The page's session in the store (issues #439, #3444): read at load, asked again while the page is open, and signed in
// again when the daemon refuses it — behind an auth gateway in place, with no page load.
import { onSessionEnded, readSession, regainSession } from '@/lib/api';
import { beginSignIn, signInThroughGateway, signInWithoutCredential, wantsGatewaySignIn, wantsNoSignIn } from '@/lib/login';
import { reauthFor, rememberReturn, takeReturn } from '@/lib/reauth';
import { useHopper, type HopperState } from './index';

const set = (s: Partial<HopperState>): void => useHopper.setState(s);
const state = () => useHopper.getState();

export async function checkSession() {
  try {
    let s = await readSession();
    // The sign-in config's `none`: nobody signs in; take the session at once (design.md "Sign-in", issue #53).
    // A gateway realm: the auth gateway in front signed the person in; take the session from its token (issue #215).
    let gatewayRefusal: string | null = null;
    if (wantsGatewaySignIn(s.authenticated, s.signIn)) {
      gatewayRefusal = await signInThroughGateway();
      if (gatewayRefusal === null) s = await readSession();
    }
    if (wantsNoSignIn(s.authenticated, s.signIn) && (await signInWithoutCredential()) === null) s = await readSession();
    set({ authed: s.authenticated, user: s.user ?? null, signIn: s.signIn, gatewayRefusal: s.authenticated ? null : gatewayRefusal });
    // Signed in again after a session ended (issue #439): back to the page the person was on.
    const back = s.authenticated ? takeReturn() : null;
    if (back && (location.hash === '' || location.hash === '#')) location.hash = back;
  } catch { /* daemon unreachable: the landing page says so */ }
  set({ sessionRead: true });
}

/** The page goes to sign-in, or loads again: nothing is asked any more. */
let leaving = false;
let sessionRenewed: () => void = () => {};
/** What the event stream does when the page took a new session: connect with it. */
export const onSessionRenewed = (fn: () => void): void => { sessionRenewed = fn; };

/**
 * The daemon refused the page's session (issue #439): its idle timeout or maximum passed, its realm changed, or
 * the gateway's token no longer checks out. Straight to sign-in with the realm it was made with, keeping the
 * page to come back to; never a page whose calls fail one by one. Behind an auth gateway the page takes a new session
 * in place (issue #3444), and loads again only when the gateway must ask the person, or they are another user now.
 * Resolves true when the page has a live session: a new one, or the one it had (the refusal was not the session's).
 */
async function sessionEnded(): Promise<boolean> {
  if (leaving) return false;
  const was = state().user;
  const loadAgain = (): false => { leaving = true; rememberReturn(location.hash); location.reload(); return false; };
  try {
    const s = await readSession();
    if (s.authenticated) return true;
    set({ signIn: s.signIn });
    const next = reauthFor(was?.realm ?? null, s.signIn);
    if (next.kind === 'gateway') {
      const now = (await signInThroughGateway().catch((e: Error) => e.message)) === null ? await readSession() : null;
      if (!now?.authenticated || now.user?.id !== was?.id) return loadAgain();
      set({ user: now.user ?? null });
      sessionRenewed();
      return true;
    }
    rememberReturn(location.hash);
    set({ authed: false, user: null });
    if (next.kind === 'redirect') { leaving = true; beginSignIn(next.realm, s.signIn.origin); }
  } catch { set({ authed: false, user: null }); /* daemon unreachable: the landing page says so */ }
  return false;
}
onSessionEnded(sessionEnded);

/** How often an open page asks whether its session still lives, so one that ended is noticed without a failing call. */
export const SESSION_CHECK_MS = 60_000;
/** Ask now: a session that ended while the page was open goes to sign-in. */
export async function recheckSession(): Promise<void> {
  if (!state().authed || leaving) return;
  try {
    const s = await readSession();
    if (!s.authenticated) await regainSession();
    else set({ user: s.user ?? null });
  } catch { /* daemon unreachable: the stream says so */ }
}
