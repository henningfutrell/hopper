// `hopper job transcript-archive` (issue #3320, src/cli-operator-transcript-archive.ts): each form is the UI call it makes;
// a zip answer is saved to its file and its size printed; a bad line is the usage.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { perform } from '../src/cli-operator-call.ts';
import { transcriptArchiveCall } from '../src/cli-operator-transcript-archive.ts';

const none = async () => undefined;

describe('hopper job transcript-archive (issue #3320)', () => {
  it('saves the zip; --list reads the manifest, --entry one entry; --day the daily archive', async () => {
    expect(transcriptArchiveCall(['j-1'])).toEqual({ role: 'operator', path: '/api/jobs/j-1/transcript-archive', save: 'job-j-1-transcripts.zip' });
    expect(transcriptArchiveCall(['j-1', '--out', 'a.zip'])).toMatchObject({ save: 'a.zip' });
    const list = transcriptArchiveCall(['j-1', '--list']);
    expect(list).toMatchObject({ role: 'operator', path: '/ui/api/jobs/j-1/transcript-archive' });
    expect(await list.body!(none)).toEqual({});
    expect(await transcriptArchiveCall(['j-1', '--entry', 'job/session.jsonl']).body!(none)).toEqual({ path: 'job/session.jsonl' });
    expect(transcriptArchiveCall(['--day', '2026-12-08'])).toEqual({ role: 'admin', path: '/api/transcript-archives/daily/2026-12-08', save: 'supporting-calls-2026-12-08.zip' });
  });

  it('writes a zip answer to its file', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'archive-')), 'a.zip');
    const out: string[] = [];
    expect(await perform(transcriptArchiveCall(['j-1', '--out', file]), async () => Buffer.from('PK zip'), { out: (t) => out.push(t) })).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe('PK zip');
    expect(JSON.parse(out.join(''))).toEqual({ saved: file, bytes: 6 });
  });

  it.each([[[]], [['j-1', 'j-2']], [['j-1', '--list', '--out', 'a.zip']], [['j-1', '--day', '2026-12-08']], [['--day', 'yesterday']]])('%j is the usage', (args) => {
    expect(() => transcriptArchiveCall(args)).toThrow(/^usage: hopper job transcript-archive/);
  });
});
