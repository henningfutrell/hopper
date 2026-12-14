// Issue #3403: an agent with no prior context learns from the hopper's own output how to run it, name a job, read the
// queue, clear each hold and who may, and how to update. `hopper guide` needs no database; `hopper help` points at it.
import { describe, expect, it } from 'vitest';
import { runCli, type CliIo } from '../../src/cli.ts';

async function run(argv: string[]) {
  const out: string[] = [];
  const io: CliIo = { env: {}, stdin: () => '', out: (x) => out.push(x), err: (x) => out.push(x) };
  return { code: await runCli(argv, io), out: out.join('') };
}

describe('hopper guide (issue #3403)', () => {
  it('prints how to run the CLI, name a job, read, clear each hold, who may, and update; no database', async () => {
    const { code, out } = await run(['guide']);
    expect(code).toBe(0);
    for (const s of [
      'podman exec "$(podman ps -q --filter label=com.docker.compose.service=hopper)" hopper <command>', 'HOPPER_REFRESH_TOKEN_FILE',
      'first\n  8 characters', 'hopper job list', 'hopper queue list', 'hopper job show <id>',
      'hopper job unquarantine <id>', 'hopper job approve-trust <id>', 'hopper intake approve <key>', 'hopper job gate-pass <id>',
      '--box', 'hopper update skill', 'hopper update drift',
    ]) expect(out, s).toContain(s);
  });

  it('hopper help names it first', async () => {
    const { out } = await run(['help']);
    expect(out.split('\n').slice(0, 5).join('\n')).toContain('hopper guide');
  });
});
