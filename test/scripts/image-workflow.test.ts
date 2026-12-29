// Issue #3540: the hopper's image is built for each platform on a runner of that platform, not under QEMU, where the
// arm64 `npm ci` crashed with an illegal instruction again and again and no image was published. Each build pushes its
// image by digest and starts it; only when both built and started does `publish` join them under the tags.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Step { uses?: string; run?: string; with?: Record<string, string> }
interface Job { 'runs-on': string; needs?: string; strategy?: { matrix: { include: { platform: string; runner: string }[] } }; steps: Step[] }

const ROOT = join(import.meta.dirname, '..', '..');
const { jobs } = parse(readFileSync(join(ROOT, '.github', 'workflows', 'image.yml'), 'utf8')) as { jobs: Record<string, Job> };
const qemu = (job: Job) => job.steps.some((s) => s.uses?.startsWith('docker/setup-qemu-action'));
const runs = (job: Job) => job.steps.map((s) => s.run ?? '').join('\n');

describe('the hopper\'s image, built on a runner of each platform (issue #3540)', () => {
  const build = jobs.build!;
  const publish = jobs.publish!;

  it('builds linux/amd64 and linux/arm64 each on a runner of that platform, with no QEMU', () => {
    expect(build.strategy!.matrix.include.map((m) => [m.platform, m.runner])).toEqual([
      ['linux/amd64', 'ubuntu-latest'],
      ['linux/arm64', 'ubuntu-24.04-arm'],
    ]);
    expect(build['runs-on']).toBe('${{ matrix.runner }}');
    expect(qemu(build)).toBe(false);
    expect(qemu(publish)).toBe(false);
  });

  it('pushes each platform by digest only, with no tag, and starts it before any tag moves', () => {
    const push = build.steps.find((s) => s.uses?.startsWith('docker/build-push-action'))!;
    expect(push.with!.platforms).toBe('${{ matrix.platform }}');
    expect(push.with!.outputs).toContain('push-by-digest=true');
    expect(push.with!.tags).toBeUndefined();
    expect(runs(build)).toContain('curl -fsS http://127.0.0.1:4790/api/health');
  });

  it('joins both platforms under the tags only after both built, and checks the image holds both', () => {
    expect(publish.needs).toBe('build');
    expect(runs(publish)).toContain('docker buildx imagetools create');
    expect(runs(publish)).toContain('test "$platforms" = "linux/amd64,linux/arm64"');
  });
});
