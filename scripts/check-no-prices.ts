// node scripts/check-no-prices.ts [dir …] — the hopper keeps no model price (issue #3499, AGENTS.md "No prices"). It shows
// only what the provider or the CLI reports: token counts, and the subscription usage and limits the provider reports. A
// hand-kept price table went stale with each new model, and its dollar figures were no charge on a subscription. This check
// fails (exit 1) when a source file holds a per-model price, a price table or book, a price setting or a cost-per-token
// field again, and names each line. Run by the pull request workflow and by test/scripts/check-no-prices.test.ts.
// Default dirs: src, ui/src, cloud, scripts, examples. Files: .ts, .tsx, .js, .mjs, .cjs, .sql, .yaml, .yml.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const DIRS = ['src', 'ui/src', 'cloud', 'scripts', 'examples'];
const EXTENSIONS = /\.(ts|tsx|js|mjs|cjs|sql|ya?ml)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);

/** Each kind of price the hopper must not hold, and how a line shows it. */
const RULES: { name: string; pattern: RegExp }[] = [
  // `'claude-opus-5-5': [4, 20, 0.2]` or `"gpt-5": { input: 1.25 }`: a model id mapped to numbers.
  { name: 'per-model price', pattern: /["'`](?:anthropic\.|us\.anthropic\.)?(?:claude|gpt|o\d|gemini|grok|mistral|llama|deepseek|qwen|command)[\w.:@-]*["'`]\s*:\s*(?:\[\s*|\{\s*(?:input|output|prompt|completion)\w*\s*:\s*)?-?\d/i },
  // A price table or price book by name (an identifier or a module path; the words in prose are not one).
  { name: 'price table or book', pattern: /\b(?:price[-_]book|PRICE_BOOK|priceBook|SHIPPED_PRICES|SHIPPED_PRICING|ModelPrice|MODEL_PRICES?|modelPrices?|priceList|PRICE_LIST|priceTable|PRICE_TABLE|pricingOf|priceOf|priceKey)\b/ },
  // A cost or price per token, per million or per thousand tokens.
  { name: 'cost-per-token field', pattern: /\b\w*(?:cost|price|usd|dollars?)Per(?:Token|Tokens|Million|Mtok|M|1k|1m|Thousand|K)\w*\b|\b\w*per_?(?:million|1m|mtok)_?(?:usd|cost|price)\w*\b|\b(?:input|output|cacheRead|cacheWrite\w*|reasoning)(?:Price|PriceUsd|UsdPer\w*)\b/i },
  // A price setting, column or table in the store.
  { name: 'price setting or table', pattern: /["'`]usagePricing["'`]|\bpriced_parts\b|\bmodel_prices?\b|\bprice_book\b|CREATE TABLE[^(]*\bprices?\b|ADD COLUMN[^,;]*\b(?:cost_usd|price\w*)\b/i },
];

/**
 * Lines that name a removed price on purpose, each with why. `file` is relative to the repo root; `match` must occur in the
 * line. Keep this list short: a new entry needs the reason it is no price the hopper holds.
 */
const ALLOWED: { file: string; match: string; why: string }[] = [
  { file: 'scripts/check-no-prices.ts', match: '', why: 'this check names what it looks for' },
  { file: 'src/store/token-ledger.ts', match: 'TOKEN_LEDGER_PRICED_PARTS_COLUMN', why: 'tenant migration 116 as it ran; tenant migration 139 drops the column' },
  { file: 'src/store/tenant-migrations-recent.ts', match: 'priced_parts', why: 'tenant migration 139 drops the column' },
  { file: 'src/store/migration-no-prices.ts', match: '', why: 'tenant migration 139 removes the stored price book' },
];

const allowed = (file: string, line: string): boolean => ALLOWED.some((a) => a.file === file && line.includes(a.match));

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (EXTENSIONS.test(name)) yield path;
  }
}

/** Each line that holds a price, as `file:line: kind: text`. */
export function findPrices(root: string, dirs: readonly string[]): string[] {
  const out: string[] = [];
  for (const dir of dirs) {
    const abs = join(root, dir);
    if (!existsSync(abs)) continue;
    for (const path of files(abs)) {
      const file = relative(root, path).split('\\').join('/');
      readFileSync(path, 'utf8').split('\n').forEach((line, i) => {
        for (const rule of RULES) if (rule.pattern.test(line) && !allowed(file, line)) out.push(`${file}:${i + 1}: ${rule.name}: ${line.trim().slice(0, 160)}`);
      });
    }
  }
  return out;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const [rootArg, ...dirs] = process.argv.slice(2);
  const found = findPrices(rootArg ?? ROOT, dirs.length ? dirs : DIRS);
  if (found.length) {
    console.error(`The hopper keeps no model price (issue #3499, AGENTS.md "No prices"). Remove each:\n${found.join('\n')}`);
    process.exit(1);
  }
  console.log('no model prices');
}
