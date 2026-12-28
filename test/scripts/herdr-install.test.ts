// scripts/herdr-install.sh, the herdr install pack (issue #3483): it installs herdr, puts it on PATH and exits 0 only once
// herdr runs. Run with a stand-in curl that gives a stand-in herdr installer: no network.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../scripts/herdr-install.sh', import.meta.url));
let home: string;
let bin: string;

function program(dir: string, name: string, body: string): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

/** A curl whose download is an installer that writes a herdr running `body` where HERDR_INSTALL_DIR says. */
function curlGives(body = 'echo "herdr 0.9.1"'): void {
  program(bin, 'curl', [
    `echo "$*" >>'${join(home, 'curl.log')}'`,
    'while [ "$1" != -o ]; do shift; done',
    `cat >"$2" <<'INSTALLER'`,
    'mkdir -p "$HERDR_INSTALL_DIR"',
    `printf '%s\\n' '#!/bin/sh' '${body}' >"$HERDR_INSTALL_DIR/herdr"`,
    'chmod +x "$HERDR_INSTALL_DIR/herdr"',
    'INSTALLER',
  ].join('\n'));
}
const downloads = (): number => (existsSync(join(home, 'curl.log')) ? readFileSync(join(home, 'curl.log'), 'utf8').trim().split('\n').length : 0);

/** Runs the pack as its one line does: the script on sh's stdin. */
function install(env: Record<string, string> = {}, input = readFileSync(SCRIPT, 'utf8')): { status: number | null; out: string; err: string } {
  const r = spawnSync('/bin/sh', [], { env: { HOME: home, PATH: bin, SHELL: '/bin/bash', ...env }, encoding: 'utf8', input });
  return { status: r.status, out: r.stdout, err: r.stderr };
}
const os = (name: string): string => program(bin, 'uname', `echo ${name}`);
const own = (): string => join(home, '.local', 'bin', 'herdr');

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'jh-herdr-pack-'));
  bin = join(home, 'bin');
  mkdirSync(bin);
  for (const tool of ['sh', 'head', 'grep', 'mkdir', 'dirname', 'mktemp', 'rm', 'cat', 'chmod']) {
    symlinkSync(execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim(), join(bin, tool));
  }
  os('Linux');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('the herdr install pack', () => {
  it('is valid sh', () => {
    expect(spawnSync('/bin/sh', ['-n', SCRIPT], { encoding: 'utf8' })).toMatchObject({ status: 0, stderr: '' });
  });

  it.skipIf(spawnSync('shellcheck', ['--version']).status !== 0)('passes shellcheck, where it is installed', () => {
    expect(spawnSync('shellcheck', ['-s', 'sh', SCRIPT], { encoding: 'utf8' })).toMatchObject({ status: 0, stdout: '' });
  });

  it('installs herdr to ~/.local/bin, puts it on PATH and says its version', () => {
    curlGives();
    const r = install();
    expect(r).toMatchObject({ status: 0, err: '' });
    expect(r.out).toContain(`herdr-install: ok: herdr 0.9.1 at ${own()}`);
    expect(readFileSync(join(home, 'curl.log'), 'utf8')).toContain('https://herdr.dev/install.sh');
    expect(readFileSync(join(home, '.bashrc'), 'utf8')).toContain('export PATH="$HOME/.local/bin:$PATH"');
  });

  it('run again, downloads nothing and changes no file', () => {
    curlGives();
    install();
    const rc = readFileSync(join(home, '.bashrc'), 'utf8');
    const again = install();
    expect(again).toMatchObject({ status: 0, err: '' });
    expect(again.out).toContain('installed already');
    expect(downloads()).toBe(1);
    expect(readFileSync(join(home, '.bashrc'), 'utf8')).toBe(rc);
  });

  it('keeps a herdr that is on PATH elsewhere, and touches no shell file', () => {
    const there = program(bin, 'herdr', 'echo "herdr 0.8.0"');
    curlGives();
    expect(install().out).toContain(`ok: herdr 0.8.0 at ${there}`);
    expect(downloads()).toBe(0);
    expect(existsSync(join(home, '.bashrc'))).toBe(false);
  });

  it('installs over a herdr that does not run', () => {
    program(join(home, '.local', 'bin'), 'herdr', 'exit 126');
    curlGives();
    const r = install();
    expect(r.status).toBe(0);
    expect(r.out).toContain('does not run: installing it again');
    expect(r.out).toContain('ok: herdr 0.9.1');
  });

  it('macOS: installs too, with the PATH line where its shells read it', () => {
    os('Darwin');
    curlGives();
    expect(install({ SHELL: '/bin/zsh' }).status).toBe(0);
    expect(readFileSync(join(home, '.zshrc'), 'utf8')).toContain('.local/bin');
    expect(install({ SHELL: '/bin/bash' }).status).toBe(0);
    expect(readFileSync(join(home, '.bash_profile'), 'utf8')).toContain('.local/bin');
  });

  it('never exits 0 without a herdr that runs', () => {
    curlGives('exit 1');
    const broken = install();
    expect(broken.status).toBe(1);
    expect(broken.err).toContain('--version\' fails');
    rmSync(own());
    program(bin, 'curl', 'exit 22');
    const offline = install();
    expect(offline.status).toBe(1);
    expect(offline.err).toContain('could not download https://herdr.dev/install.sh');
    program(bin, 'curl', 'while [ "$1" != -o ]; do shift; done; echo "exit 3" >"$2"');
    expect(install()).toMatchObject({ status: 1, err: expect.stringContaining('installer failed') });
  });

  it('says where to run it on a system it does not support', () => {
    os('MINGW64_NT-10.0');
    const r = install();
    expect(r.status).toBe(1);
    expect(r.err).toContain('WSL2');
  });

  it('cut short on its way, runs nothing', () => {
    curlGives();
    const text = readFileSync(SCRIPT, 'utf8');
    install({}, text.slice(0, text.lastIndexOf('main "$@"')));
    expect(downloads()).toBe(0);
  });

  it('on a joined computer with no herdr session, says how to add it for herdr-claude', () => {
    const units = join(home, '.config', 'systemd', 'user');
    mkdirSync(units, { recursive: true });
    writeFileSync(join(units, 'hopper-client.service'), '');
    curlGives();
    expect(install().out).toContain('for herdr-claude too, run the hopper\'s install line again');
  });
});
