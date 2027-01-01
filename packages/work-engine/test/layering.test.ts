import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { Attribution, WorkEngineHost, WorkItem, WorkSubmission } from '../src/index.ts';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

/** Every module specifier a TypeScript file imports or re-exports, static or dynamic. */
function specifiers(text: string): string[] {
  const found: string[] = [];
  const patterns = [/\b(?:import|export)\s[^'"]*?\bfrom\s*['"]([^'"]+)['"]/g, /\bimport\s*['"]([^'"]+)['"]/g, /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g];
  for (const pattern of patterns) for (const m of text.matchAll(pattern)) if (m[1] !== undefined) found.push(m[1]);
  return found;
}

/** A specifier that brings git or GitHub into the core, or reaches out of the package into the hopper. */
function forbidden(specifier: string): boolean {
  if (/git|octokit/i.test(specifier)) return true;
  if (specifier.startsWith('.')) return specifier.startsWith('../');
  return !specifier.startsWith('node:') || specifier === 'node:child_process';
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sourceFiles(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
  );
}

describe('the work engine core', () => {
  it('has no git or GitHub import, and imports nothing outside its own src/', () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(0);
    const bad = files.flatMap((f) => specifiers(readFileSync(f, 'utf8')).filter(forbidden).map((s) => `${f}: ${s}`));
    expect(bad).toEqual([]);
  });

  it('the scan sees the imports it must refuse', () => {
    const text = [
      "import { Octokit } from '@octokit/rest';",
      "import type { X } from 'simple-git';",
      "export { y } from '../../../src/github-proxy/token.ts';",
      "import 'isomorphic-git';",
      "const m = await import('node:child_process');",
      "import { ok } from './registry.ts';",
    ].join('\n');
    expect(specifiers(text).filter(forbidden)).toEqual([
      '@octokit/rest',
      'simple-git',
      '../../../src/github-proxy/token.ts',
      'isomorphic-git',
      'node:child_process',
    ]);
  });

  it('a work item with no repository carries its whole attribution through submitWork', async () => {
    const attribution: Attribution = { owner_user: 'user-7', app: 'notes-app' };
    const item: WorkItem = {
      id: 'wi-42',
      tenant_id: 'tenant-1',
      kind: 'report',
      title: 'Weekly report',
      summary: 'Write the weekly report.',
      content_hash: 'sha256:abc',
      phase: 'queued',
      detail_state: 'new',
      provenance: { plugin_id: 'notes', received_at: '2027-01-01T00:00:00.000Z' },
      trust: { level: 'approved', reason: 'owner wrote it' },
      private: true,
      private_tags: [],
      repo_or_goal: { type: 'goal', goal: 'a weekly report for the team' },
      source_identities: [{ source: 'notes', source_kind: 'local', source_key: 'note-9' }],
      attribution,
    };
    const got: WorkSubmission[] = [];
    const host: Pick<WorkEngineHost, 'submitWork'> = {
      submitWork: async (input) => {
        got.push(structuredClone(input));
        return { ok: true, work_item_id: 'wi-42', dispatch: { delivered: 0, duplicate: false, failures: [] } };
      },
    };
    const submission: WorkSubmission = { kind: 'work_item', source: 'notes', source_kind: 'local', source_event_key: 'note-9@1', work_item: item };
    expect(await host.submitWork(submission)).toMatchObject({ ok: true, work_item_id: 'wi-42' });
    expect(got[0]?.kind === 'work_item' && got[0].work_item.attribution).toEqual({ owner_user: 'user-7', app: 'notes-app' });
    expectTypeOf<WorkItem['attribution']>().toEqualTypeOf<Attribution>();
    expectTypeOf<Attribution>().toEqualTypeOf<{ owner_user: string; app: string }>();
    // @ts-expect-error attribution is required: a work item without it does not type-check
    const _missing: WorkItem = { ...item, attribution: undefined };
  });
});
