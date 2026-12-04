// The prompt filters at a job's push (issue #3176 part 10, design.md "Prompt filters"): with the `promptFilters` control on
// for the repository a job pushes to — or its org, all the user's work, or the job's machine —, the lines each branch of
// the push adds to persistent instruction files are read in the user's mirror and pass the filters. A line a filter takes
// out refuses the push, with the files and filters named; a push git cannot read is refused too, as an unread push is no
// checked push. Off (the default), nothing is read and the push goes on as before.
import { filterInstructionLines, instructionFilterReason } from '../domain/instruction-files.ts';
import { effectiveSecurityControls, type SecurityControlsSettings } from '../domain/security-controls.ts';
import type { ReadInstructionLines } from '../git-mirror/instruction-lines.ts';
import type { GitRemote } from '../git-mirror/mirrors.ts';
import type { GitUser } from '../github-proxy/git-broker.ts';

export function instructionFilterGate(o: {
  /** The user's security controls, read at each push, so a change applies with no restart. */
  controls(): SecurityControlsSettings;
  /** Absent: no mirror reads the push, so a push the control covers is refused. */
  read?: ReadInstructionLines;
  remote(repo: string): () => Promise<GitRemote>;
}): NonNullable<GitUser['instructionFilter']> {
  return async (push) => {
    if (!effectiveSecurityControls(o.controls(), { repo: push.repo, machine: push.machine }).promptFilters.on) return { ok: true };
    const added = o.read ? await o.read(push.repo, o.remote(push.repo), { base: push.base, new: push.new, pack: push.pack }).catch(() => undefined) : undefined;
    if (!added) {
      return { ok: false, filtered: [], reason: `the hopper could not read the instruction files of ${push.new.slice(0, 12)}, and its prompt filter is on for ${push.repo}: push again in a few minutes` };
    }
    const filtered = filterInstructionLines(added);
    return filtered.length === 0 ? { ok: true } : { ok: false, filtered, reason: instructionFilterReason(filtered) };
  };
}
