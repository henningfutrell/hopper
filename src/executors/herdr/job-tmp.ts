// The job's temp dir (issue #506), its TMPDIR: short, so a Unix socket path under it fits. Beside start.ts for its size.
import { shellQuote } from '../ssh.ts';

/**
 * The job's temp dir (issue #506), its TMPDIR: a real directory of its own, short. A Unix socket path takes at most 108
 * bytes, and a tool binds its sockets under TMPDIR (Chromium's `org.chromium.Chromium.XXXXXX/SingletonSocket` alone
 * takes 45), so TMPDIR takes at most TMPDIR_MAX. The scratch dir's own path is longer, and a link to it was not enough: a
 * tool that resolves the link (Chromium did) is back at the long path. The reap removes it with the scratch dir.
 */
export const jobTmpOf = (jobId: string): string => `/tmp/hopper-${jobId}`;

/** The longest TMPDIR under which `org.chromium.Chromium.XXXXXX/SingletonSocket` fits in a socket path's 107 bytes. */
export const TMPDIR_MAX = 62;

/** The warning a job gets when its TMPDIR is longer than TMPDIR_MAX (issue #506), else undefined. */
export const tmpTooLong = (tmp: string): string | undefined => tmp.length > TMPDIR_MAX
  ? `warning: the job's TMPDIR ${tmp} is ${tmp.length} characters, more than ${TMPDIR_MAX}: a Unix socket path under it, such as Chromium's SingletonSocket, is longer than the 107 a socket path can take`
  : undefined;

/**
 * Makes the job's temp dir, a real directory of the user's alone; fails when what is there is not that. The temp link a
 * job made before (a link to its scratch dir) is replaced; a link to anywhere else is not.
 */
export const mkTmpCommand = (scratch: string, jobId: string): string => {
  const t = shellQuote(jobTmpOf(jobId));
  return `{ [ ! -L ${t} ] || { [ "$(readlink ${t})" = ${shellQuote(scratch)} ] && rm -f ${t}; }; } && mkdir -p -m 700 ${t} && [ -d ${t} ] && [ ! -L ${t} ] && [ -O ${t} ]`;
};

/**
 * The job's temp dir (issue #506), except under Git for Windows (MSYS, Cygwin, issue #691), whose `ln -s` copied the
 * directory and whose paths name `C:/…` as `/c/…`. There TMPDIR and Claude's temp dir are the scratch dir itself, set
 * in the pane's shell, where Claude starts.
 */
export const tmpCommand = (scratch: string, jobId: string): string => {
  const s = shellQuote(scratch);
  return `{ case "$(uname -s 2>/dev/null)" in MINGW*|MSYS*|CYGWIN*) export TMPDIR=${s} CLAUDE_CODE_TMPDIR=${s};; *) ${mkTmpCommand(scratch, jobId)};; esac; }`;
};
