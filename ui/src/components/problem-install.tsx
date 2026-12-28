// What a Herdr required problem's card asks for (issue #3483, design.md "The herdr install pack"): the one line that
// installs herdr on the machine, to copy and run there.
import type { ProblemView } from '../model/wire';
import { CommandLine } from './command-line';

export function ProblemInstall({ p, install }: { p: ProblemView; install: NonNullable<ProblemView['install']> }) {
  return (
    <div data-slot="install" className="space-y-1 text-xs text-muted-foreground">
      <div>Run this on {p.scope.machineId ?? 'the machine'}. When it says ok, resolve the problem.</div>
      <CommandLine command={install.command} />
    </div>
  );
}
