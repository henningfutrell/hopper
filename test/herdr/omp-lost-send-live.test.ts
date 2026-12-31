import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ompBackgroundWork, ompInputBoxText, ompShowsBusy } from '../../src/executors/herdr/omp-screen.ts';

// The last 20 lines of the panes of DBC jobs 94017460 and d2f05b5e, as saved in their
// "the prompt never reached omp after 3 sends" errors. omp was working, with subagents running.
const fixture = (name: string) => readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8');
const live = [
  ['94017460', fixture('omp-busy-subagents-94017460.txt'), '2 running agents'],
  ['d2f05b5e', fixture('omp-busy-subagents-d2f05b5e.txt'), '3 running agents'],
] as const;

describe('omp pane text from the false lost-send failures', () => {
  it.each(live)('job %s: the footer hint about running agents is not unsent input', (_job, screen) => {
    expect(ompInputBoxText(screen) ?? '').toBe('');
  });

  it.each(live)('job %s: running subagents count as background work', (_job, screen, work) => {
    expect(ompBackgroundWork(screen)).toBe(work);
  });

  it.each(live)('job %s: omp shows busy, so a send is not lost', (_job, screen) => {
    expect(ompShowsBusy(screen)).toBe(true);
  });

  it('still reads a prompt left unsent in the composer, beside the footer hint', () => {
    const screen = live[0][1].replace(/(\n ⠇ 1m >[^\n]*\n)/, '$1a prompt not yet submitted\n');
    expect(ompInputBoxText(screen)).toBe('a prompt not yet submitted');
  });

  it('an idle omp composer with its usual hint is empty and not busy', () => {
    const idle = [' Paint the shed', ' Painted blue.', ' π > ⬢ fake-1 > 📁 /work ▶────────', '', '╰─                    ⇧⇥ to change thinking effort'].join('\n');
    expect(ompInputBoxText(idle)).toBe('');
    expect(ompShowsBusy(idle)).toBe(false);
    expect(ompBackgroundWork(idle)).toBeUndefined();
  });
});
