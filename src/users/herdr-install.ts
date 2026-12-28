// Which URL the herdr install pack's line names for a machine (issue #3483, design.md "The herdr install pack"): the
// hopper's, as that machine reaches it, so the line runs there as it is.
import { herdrInstallAt, type HerdrInstall } from '../domain/herdr-install.ts';
import type { MachineSnapshot } from '../domain/types.ts';

export interface HerdrInstallOptions {
  machines(): Promise<readonly MachineSnapshot[]>;
  /** The hopper's URL as the machine reaches it; undefined: not known. */
  url(machine: MachineSnapshot): string | undefined;
  /** The hopper's URL for a machine whose own is not known, such as one not added yet. */
  otherwise(): string;
}

/** The pack for a machine by its id; no id: this machine, before it is added. */
export function herdrInstallFor(o: HerdrInstallOptions): (machine?: string) => Promise<HerdrInstall> {
  return async (id) => {
    const m = id === undefined ? { id: 'this machine', label: '', maxLanes: 0, online: true, executors: [] } : (await o.machines()).find((x) => x.id === id);
    // A client target's door takes only its jobs' requests: its line goes to the URL it dialled in at.
    const { door: _door, ...client } = m?.client ?? {};
    return herdrInstallAt((m && o.url(m.client ? { ...m, client } : m)) ?? o.otherwise());
  };
}
