// scripts/client-install.sh finds a Node.js that nvm installed (issue #3468): nvm puts it on PATH in interactive
// shells only, and the line Add machine shows runs in a plain sh. Run with fake nodes, no systemd, no network.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../scripts/client-install.sh', import.meta.url));
const LINE = 'http://127.0.0.1:1#code';

let home: string;
let bin: string;

/** An executable sh script `name` in `dir`. */
function program(dir: string, name: string, body: string): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

/** A node of `version`: it answers its version and the install's version check, and does nothing else. */
const node = (dir: string, version: string): string =>
  program(dir, 'node', `case "$1" in --version) echo v${version};; -e) exit ${Number(version.split('.')[0]) >= 24 ? 0 : 1};; esac`);

const nvmNode = (nvm: string, version: string): string => node(join(nvm, 'versions', 'node', `v${version}`, 'bin'), version);

/** Runs the install with only `bin` on PATH: without systemctl it prints the commands that run the client. */
function install(env: Record<string, string> = {}): { status: number | null; out: string; err: string } {
  const r = spawnSync('/bin/sh', [SCRIPT, LINE], { env: { HOME: home, PATH: bin, ...env }, encoding: 'utf8' });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'jh-install-nvm-'));
  bin = join(home, 'bin');
  program(bin, 'herdr', ':');
  for (const tool of ['sort', 'tail', 'dirname']) {
    symlinkSync(execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim(), join(bin, tool));
  }
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('client-install.sh and a Node.js from nvm', () => {
  it('uses the newest one in ~/.nvm when node is not on PATH', () => {
    nvmNode(join(home, '.nvm'), '24.9.0');
    const newest = nvmNode(join(home, '.nvm'), '24.18.0');
    nvmNode(join(home, '.nvm'), '22.20.0');
    const r = install();
    expect(r.err).toBe('');
    expect(r.status).toBe(0);
    expect(r.out).toContain(`do ${newest} `);
  });

  it('looks in NVM_DIR when it is set', () => {
    const nvm = join(home, 'my nvm');
    const own = nvmNode(nvm, '24.18.0');
    const r = install({ NVM_DIR: nvm });
    expect(r.err).toBe('');
    expect(r.out).toContain(`do ${own} `);
  });

  it('looks in XDG_CONFIG_HOME/nvm, where nvm installs itself when that is set', () => {
    const own = nvmNode(join(home, 'cfg', 'nvm'), '24.18.0');
    expect(install({ XDG_CONFIG_HOME: join(home, 'cfg') }).out).toContain(`do ${own} `);
  });

  it('uses it when the node on PATH is too old', () => {
    node(bin, '18.19.1');
    const own = nvmNode(join(home, '.nvm'), '24.18.0');
    expect(install().out).toContain(`do ${own} `);
  });

  it('keeps the node on PATH when it is new enough', () => {
    const onPath = node(bin, '24.1.0');
    nvmNode(join(home, '.nvm'), '26.0.0');
    expect(install().out).toContain(`do ${onPath} `);
  });

  it('uses the herdr the herdr pack put in ~/.local/bin, before a new shell has it on PATH (issue #3483)', () => {
    node(bin, '24.1.0');
    rmSync(join(bin, 'herdr'));
    const own = program(join(home, '.local', 'bin'), 'herdr', ':');
    const r = install();
    expect(r.err).toBe('');
    expect(r.out).toContain(`${own} --session hopper-client server`);
  });

  it('with no herdr, names the herdr pack of the hopper it joins (issue #3483)', () => {
    node(bin, '24.1.0');
    rmSync(join(bin, 'herdr'));
    expect(install().err).toContain("curl -fsSL 'http://127.0.0.1:1/client/herdr' | sh");
  });

  it('says what is missing when there is none, or only an old one', () => {
    const none = install();
    expect(none.status).toBe(1);
    expect(none.err).toContain('node is not installed');
    nvmNode(join(home, '.nvm'), '22.20.0');
    const old = install();
    expect(old.status).toBe(1);
    expect(old.err).toContain('v22.20.0 is too old');
  });
});
