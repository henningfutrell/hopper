// scripts/update.sh and the health list (issue #3405): before the update it saves the hopper's red items (`hopper red`) to
// hopper-red-before.json; after the restart it compares them (`hopper red compare`), prints the changes, and fails when a
// critical item is new — and rolls back to the version before when the person accepts it (HOPPER_UPDATE_RED_ROLLBACK=1,
// or y on the terminal). A hopper that gives no list before is updated as before, and says it cannot compare.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { composeCalls, dirs, IMAGE, KEY, servers, update } from '../support/update-script.ts';

afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((done) => s.close(done));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const BEFORE = '{"at":"2026-12-14T10:00:00.000Z","red":1,"items":[]}';
const NEW_CRITICAL = '{"before":"b","after":"a","newCritical":[{"id":"component-watcher:ledger-github:drift"}],"new":[],"gone":[]}';

describe('scripts/update.sh and the health list (issue #3405)', () => {
  it('saves the red items before, compares them after the restart, and is done when no critical item is new', () => {
    const r = update({ masterKey: KEY, stack: 'podman-compose', env: { STUB_RED_BEFORE: BEFORE, STUB_RED_BEFORE_EXIT: '1', STUB_RED_COMPARE: '{"newCritical":[],"new":[],"gone":[]}' } });
    expect(r.status, r.out).toBe(0);
    expect(r.read('hopper-red-before.json')).toBe(`${BEFORE}\n`);
    expect(r.read('.red-compare-input')).toBe(`${BEFORE}\n`);
    const saved = r.calls.findIndex((c) => c.startsWith('podman exec ') && c.includes(' hopper red |'));
    const compared = r.calls.findIndex((c) => c.includes(' hopper red compare'));
    expect(saved).toBeGreaterThan(-1);
    expect(saved).toBeLessThan(r.calls.findIndex((c) => c.includes(' down ')));
    expect(compared).toBeGreaterThan(r.calls.findIndex((c) => c.includes(' up -d ')));
    expect(r.out).toMatch(/no new critical red item after the update/);
    expect(r.out).toMatch(/done: the hopper runs/);
  });

  it('fails, prints the changes and keeps the new version when a critical item is new and nobody accepts the rollback', () => {
    const r = update({ masterKey: KEY, stack: 'podman-compose', env: { STUB_RED_BEFORE: BEFORE, STUB_RED_COMPARE: NEW_CRITICAL, STUB_RED_COMPARE_EXIT: '1', STUB_IMAGES: `sha256:${'e'.repeat(64)}` } });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('component-watcher:ledger-github:drift');
    expect(r.out).toMatch(/new critical red items after the update/);
    expect(r.out).toMatch(/HOPPER_UPDATE_RED_ROLLBACK=1/);
    expect(r.out).not.toMatch(/done: the hopper runs/);
    expect(r.read('compose.yaml')).not.toBe(r.read('compose.yaml.bak'));
    expect(composeCalls(r.calls).at(-1)).toBe(`podman-compose -p hopper up -d | HOPPER_IMAGE=${IMAGE}`);
    expect(r.calls.filter((c) => c.startsWith('podman rmi '))).toEqual([]);
  });

  it('rolls back to the version before when a critical item is new and the rollback is accepted', () => {
    const before = 'd'.repeat(64);
    const r = update({ masterKey: KEY, stack: 'podman-compose', env: { STUB_RED_BEFORE: BEFORE, STUB_RED_COMPARE: NEW_CRITICAL, STUB_RED_COMPARE_EXIT: '1', STUB_BEFORE_IMAGE: `sha256:${before}`, HOPPER_UPDATE_RED_ROLLBACK: '1' } });
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/The update rolled back/);
    expect(r.out).toMatch(/back on the image it ran before \(dddddddddddd\)/);
    expect(r.read('compose.yaml')).toBe(r.read('compose.yaml.bak'));
    expect(composeCalls(r.calls).slice(-2)).toEqual(['podman-compose -p hopper down | HOPPER_IMAGE=', 'podman-compose -p hopper up -d | HOPPER_IMAGE=']);
  });

  it('asks on the terminal whether to roll back', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jh-update-tty-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'tty'), 'y\n');
    const r = update({ masterKey: KEY, stack: 'podman-compose', tty: join(dir, 'tty'), env: { STUB_RED_BEFORE: BEFORE, STUB_RED_COMPARE: NEW_CRITICAL, STUB_RED_COMPARE_EXIT: '1' } });
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/roll back to the version before/);
    expect(r.out).toMatch(/The update rolled back/);
  });

  it('updates as before and says it cannot compare when the hopper gives no list before', () => {
    const r = update({ masterKey: KEY, stack: 'podman-compose', env: { STUB_RED_BEFORE_EXIT: '2' } });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/gives no health list/);
    expect(r.calls.filter((c) => c.includes('hopper red compare'))).toEqual([]);
    expect(() => r.read('hopper-red-before.json')).toThrow();
  });

  it('goes on, and says so, when the compare itself fails', () => {
    const r = update({ masterKey: KEY, stack: 'podman-compose', env: { STUB_RED_BEFORE: BEFORE, STUB_RED_COMPARE: 'no hopper answers', STUB_RED_COMPARE_EXIT: '1' } });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/the health list could not be compared \(exit 1\)/);
  });
});
