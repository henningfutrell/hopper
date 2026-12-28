// A stand-in herdr first on PATH (issue #3477), for a test that runs an omp job: the executor looks for herdr on the
// job's machine before it starts, and the machine the tests run on (a CI runner) may have none.
import { mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** Writes the stand-in to `<dir>/herdr-bin/herdr` and puts that dir first on this process's PATH. */
export function useStandInHerdr(dir: string): void {
  const bin = join(dir, 'herdr-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'herdr'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`;
}
