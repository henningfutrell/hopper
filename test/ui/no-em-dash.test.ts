// The UI's own copy has no em-dash (issue #3502): every string, template and JSX text in ui/src, and the event
// summaries the UI shows, use a colon, a comma or a plain sentence. A value with nothing to show is "-". Comments may
// keep one: they are not shown.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const UI = join(import.meta.dirname, '../../ui/src');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
const TEXT = new Set([ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle, ts.SyntaxKind.TemplateTail, ts.SyntaxKind.JsxText]);

/** Each string or JSX text of a file that holds an em-dash, as `file:line`. */
function dashes(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const hits: string[] = [];
  const visit = (n: ts.Node): void => {
    if (TEXT.has(n.kind) && n.getText(sf).includes('—')) hits.push(`${relative(UI, file)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return hits;
}

describe('no em-dash in the UI copy', () => {
  it('no string or JSX text in ui/src holds one', () => {
    expect(files(UI).flatMap(dashes)).toEqual([]);
  });
  it('no event summary holds one', () => {
    const summaries = JSON.parse(readFileSync(join(UI, 'model/event-summaries.json'), 'utf8')) as Record<string, string>;
    expect(Object.entries(summaries).filter(([, s]) => s.includes('—')).map(([t]) => t)).toEqual([]);
  });
});
