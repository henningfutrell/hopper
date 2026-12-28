// Claude's trust dialog, read off the screen (issues #361, #3490): which directory it asks about, in each form Claude has
// given it. Pure. What may be trusted is trust-workspace.ts's to say.

/** Text of a dialog with all whitespace, and the bar a narrow pane draws before a wrapped line, removed. */
const unwrapped = (s: string): string => s.replace(/^\s*│/gm, '').replace(/\s+/g, '').replace(/\/+$/, '');

/** The directory a trust dialog asks about, and the one Claude was opened from when it names that too, both without whitespace. */
function trustAsked(text: string): { dir: string; from?: string } | undefined {
  // Up to 2.1.292: "Accessing workspace:", the directory, "Quick safety check".
  const old = text.lastIndexOf('Accessing workspace:');
  const check = text.indexOf('Quick safety check', old);
  if (old >= 0 && check >= 0 && text.includes('trust this folder')) return { dir: unwrapped(text.slice(old + 'Accessing workspace:'.length, check)) };
  // 2.1.358 (issue #3490): "Trust this folder?", or "Trust this repository?" with its main checkout, then "Opened from" a linked worktree.
  const at = [...text.matchAll(/^\s*Trust this (folder|repository)\?\s*$/gm)].at(-1);
  if (!at) return undefined;
  const rest = text.slice(at.index + at[0].length);
  const end = rest.indexOf('Files here can run code');
  if (end < 0 || !new RegExp(`Yes, I trust this ${at[1]}\\s*$`, 'm').test(rest.slice(end))) return undefined;
  const [dir, from] = rest.slice(0, end).split(/^[\s│]*Opened from\s/m);
  return { dir: unwrapped(dir!), ...(from !== undefined ? { from: unwrapped(from) } : {}) };
}

/**
 * Claude's trust dialog, in any of its forms, for a Claude that starts in `cwd`: it names exactly that directory, or
 * `main`, the main checkout it is a linked worktree of, opened from it — which Claude leaves out when `cwd` is inside `main`.
 * Paths are compared with all whitespace removed.
 */
export function isTrustDialog(text: string, cwd: string, main?: string): boolean {
  const asked = trustAsked(text);
  if (!asked || asked.dir === '') return false;
  const [here, top] = [unwrapped(cwd), main === undefined ? undefined : unwrapped(main)];
  if (asked.from === undefined) return asked.dir === here || (asked.dir === top && here.startsWith(`${top}/`));
  return asked.dir === top && asked.from === here;
}
