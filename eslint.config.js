import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // test/e2e/sse-vault-wiremock/driver.ts runs from the checkout root (/src/e2e-driver.ts): its imports resolve only there.
  { ignores: ['node_modules/**', 'data/**', 'coverage/**', 'ui/dist/**', 'site/dist/**', 'test/e2e/sse-vault-wiremock/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'max-lines': ['error', { max: 300, skipBlankLines: true, skipComments: true }],
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  {
    files: ['scripts/**', 'src/main.ts', 'cloud/main.ts', 'src/startup-log.ts', 'src/vault/main.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    // The work engine's core (issue #3592) knows no git and no GitHub, and nothing of the hopper's src/:
    // git plugins live outside it. packages/work-engine/test/layering.test.ts checks the same.
    files: ['packages/work-engine/src/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { regex: '[Gg][Ii][Tt]|[Oo]ctokit', message: 'The work engine core has no git or GitHub import.' },
          { group: ['../**', '**/src/**'], message: 'The work engine core imports nothing outside its own src/.' },
        ],
        paths: [{ name: 'node:child_process', message: 'The work engine core runs no process.' }],
      }],
    },
  },
  {
    files: ['ui/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: { ...reactHooks.configs.recommended.rules },
  },
  {
    // Vendored shadcn/ui components: kept as the CLI writes them, so a re-add diffs cleanly.
    files: ['ui/src/components/ui/**'],
    rules: { 'react-hooks/purity': 'off', 'max-lines': 'off' },
  },
);
