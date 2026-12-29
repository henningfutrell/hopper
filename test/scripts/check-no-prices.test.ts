// The no-prices check (scripts/check-no-prices.ts, issue #3499): the hopper keeps no model price and works out no cost. A
// hand-kept price table went stale with each new model (a model released after its last edit raised an alert per job), and
// its dollar figures were no charge on a subscription. The repository holds none now, and each kind of price fails the check.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { useTempDirs } from '../plugins/support.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const temp = useTempDirs();

function check(root?: string) {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'check-no-prices.ts'), ...(root ? [root, 'src'] : [])], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

function withSource(text: string): string {
  const root = temp();
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), `${text}\n`);
  return root;
}

describe('the no-prices check (issue #3499)', () => {
  it('finds no model price in the repository', () => {
    const r = check();
    expect(r.out).toBe('no model prices\n');
    expect(r.code).toBe(0);
  });

  it.each([
    ['a per-model price list', "const LIST = { 'claude-opus-5-6': [5, 25, 0.5] };", 'per-model price'],
    ['a per-model price object', 'const P = { "gpt-5": { input: 1.25, output: 10 } };', 'per-model price'],
    ['a Bedrock model id with a price', "const P = { 'us.anthropic.claude-sonnet-5': 3 };", 'per-model price'],
    ['a price book module', "import { pricingOf } from './price-book.ts';", 'price table or book'],
    ['shipped prices', 'export const SHIPPED_PRICES = [];', 'price table or book'],
    ['a cost per token', 'const costPerToken = 0.000003;', 'cost-per-token field'],
    ['a price per million tokens', 'interface M { usdPerMillion: number }', 'cost-per-token field'],
    ['an input price field', 'type T = { inputPrice: number };', 'cost-per-token field'],
    ['the price book setting', "write('usagePricing', '{}');", 'price setting or table'],
    ['a price table', "db.exec('CREATE TABLE IF NOT EXISTS model_prices (model TEXT)');", 'price setting or table'],
    ['a cost column', "db.exec('ALTER TABLE usage_events ADD COLUMN cost_usd NUMERIC');", 'price setting or table'],
  ])('fails on %s', (_, line, kind) => {
    const r = check(withSource(line));
    expect(r.code).toBe(1);
    expect(r.out).toContain(`src/a.ts:1: ${kind}:`);
  });

  it('passes token counts, provider-reported limits and a cost the CLI reports', () => {
    const r = check(withSource([
      'const counts = { input: 120, output: 40, cacheRead: 10_000, cacheWrite: 200, cacheWrite1h: 100 };',
      "const models = { 'claude-opus-5-6': 'strong' };",
      'const costUsd = result.total_cost_usd;',
      '// The price book was removed: the hopper keeps no price.',
    ].join('\n')));
    expect(r.out).toBe('no model prices\n');
    expect(r.code).toBe(0);
  });
});
