// The herdr install pack (issue #3483, design.md "The herdr install pack"): the script the hopper serves that installs
// herdr on a machine, and the one line that runs it. Every message that says herdr is missing carries that line. Pure.

/** Where the hopper serves the pack (scripts/herdr-install.sh), to any machine that reaches it, with no session. */
export const HERDR_INSTALL_PATH = '/client/herdr';

/** `url`: the pack at the hopper's URL as the machine reaches it; `command`: the line that runs it there. */
export interface HerdrInstall { url: string; command: string }

export function herdrInstallAt(hopperUrl: string): HerdrInstall {
  const url = `${hopperUrl.replace(/\/+$/, '')}${HERDR_INSTALL_PATH}`;
  return { url, command: `curl -fsSL '${url}' | sh` };
}

const IN_TEXT = new RegExp(`curl -fsSL '(https?://[^'\\s]+)${HERDR_INSTALL_PATH}' \\| sh`);

/** The pack a refusal names (`herdrRequiredError`): the one its machine reaches. Undefined: it names none. */
export function herdrInstallIn(text: string): HerdrInstall | undefined {
  const at = IN_TEXT.exec(text)?.[1];
  return at === undefined ? undefined : herdrInstallAt(at);
}
