// Issue #3606: the daemon imports runtime packages from packages/ (the work engine) by relative path, so the image
// must hold each one at the path the import names, or the daemon stops at start with ERR_MODULE_NOT_FOUND.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(path);
    return e.name.endsWith('.ts') ? [path] : [];
  });
}

/** The packages/<name> directories that a file under src/ imports. */
function importedPackages(): Set<string> {
  const names = new Set<string>();
  for (const file of sourceFiles(join(ROOT, 'src'))) {
    for (const m of readFileSync(file, 'utf8').matchAll(/from\s+'((?:\.\.\/)+packages\/([^/']+)\/[^']*)'/g)) {
      const target = relative(ROOT, join(file, '..', m[1]));
      if (target.startsWith(`packages/${m[2]}/`)) names.add(m[2]);
    }
  }
  return names;
}

describe('the image holds every package the daemon imports', () => {
  const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');
  const daemonStage = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
  const dockerignore = readFileSync(join(ROOT, '.dockerignore'), 'utf8').split('\n').map((l) => l.trim());

  it('the daemon imports the work engine from packages/', () => {
    expect(importedPackages()).toContain('work-engine');
  });

  it('the daemon stage copies packages/ to /app/packages, beside src/', () => {
    expect(daemonStage).toMatch(/^COPY packages \.\/packages$/m);
  });

  it('.dockerignore leaves out no imported package source, only its tests', () => {
    for (const name of importedPackages()) {
      expect(dockerignore).not.toContain('packages');
      expect(dockerignore).not.toContain(`packages/${name}`);
      expect(dockerignore).not.toContain(`packages/${name}/src`);
    }
    expect(dockerignore).toContain('packages/*/test');
  });
});
