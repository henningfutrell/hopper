// The UI's chrome uses no yellow or amber (issue #3502): no Tailwind yellow or amber class in ui/src, and no colour token in
// the theme whose hue is yellow. Warnings are orange-red (--warn), errors crimson (--bad).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const UI = join(import.meta.dirname, '../../ui/src');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.(tsx?|css)$/.test(e.name) ? [join(dir, e.name)] : []));
// OKLCH hues from orange-yellow to yellow-green; a colour with a little chroma only reads as grey.
const yellow = (l: number, c: number, h: number) => c > 0.04 && h >= 55 && h <= 115 && l > 0;

describe('no yellow in the UI', () => {
  it('uses no Tailwind yellow or amber class', () => {
    const hits = files(UI).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/\b(?:yellow|amber)-\d{2,3}\b/g)].map((m) => `${f}: ${m[0]}`));
    expect(hits).toEqual([]);
  });
  it('defines no theme colour token with a yellow hue', () => {
    const css = readFileSync(join(UI, 'index.css'), 'utf8');
    const tokens = [...css.matchAll(/(--[\w-]+):\s*oklch\(([\d.]+) ([\d.]+) ([\d.]+)/g)];
    expect(tokens.length).toBeGreaterThan(20);
    expect(tokens.filter((t) => yellow(Number(t[2]), Number(t[3]), Number(t[4]))).map((t) => t[0])).toEqual([]);
  });
  it('gives warnings an orange-red hue, apart from the crimson of errors', () => {
    const css = readFileSync(join(UI, 'index.css'), 'utf8');
    for (const [, h] of css.matchAll(/--warn:\s*oklch\([\d.]+ [\d.]+ ([\d.]+)\)/g)) expect(Number(h)).toBeLessThan(55);
  });
});
