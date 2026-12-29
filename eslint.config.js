import { defineConfig, globalIgnores } from 'eslint/config'
import neostandard, { resolveIgnoresFromGitignore } from 'neostandard'
import tseslint from 'typescript-eslint'
import globals from 'globals'
import { builtinModules } from 'node:module'

// Package boundaries are documented in docs/architecture.md. A later block replaces
// the whole rule for its files, so each list repeats the shared deep-import ban.
const deepImports = {
  group: ['@magplay/*/**'],
  message: 'Import a workspace package by its name; its index is the public API.',
}
const nodeBuiltins = {
  group: ['node:*', ...builtinModules.filter(name => !name.startsWith('_'))],
  message: 'This code runs without Node: no Node built-ins.',
}
const serverOnly = {
  group: ['@magplay/observability', '@magplay/http-kit', '@magplay/seekable-tar', '@magplay/indexers', '@magplay/torrent-engine', '@magplay/playback', '@magplay/server', 'magdex'],
  message: 'The client may only use api-contract (wire types, settings schema and codec keys) and release-info.',
}
const restrictImports = (...patterns) => ({ 'no-restricted-imports': ['error', { patterns }] })

export default defineConfig(
  globalIgnores(resolveIgnoresFromGitignore()),
  neostandard({ ts: true }),
  // Client pages, and e2e callbacks that run inside page.evaluate()
  { files: ['apps/client/**', 'apps/mocks/src/**', 'tests/e2e/**'], languageOptions: { globals: globals.browser } },
  { rules: restrictImports(deepImports) },
  // Tests run under node:test, so they may import Node built-ins
  { files: ['packages/api-contract/**', 'packages/release-info/**'], ignores: ['**/*.test.*'], rules: restrictImports(deepImports, nodeBuiltins, serverOnly) },
  { files: ['apps/client/**'], ignores: ['**/*.test.*'], rules: restrictImports(deepImports, nodeBuiltins, serverOnly) },
  // magdex stands alone, so it can move to its own repository
  { files: ['packages/magdex/**', 'packages/title-matcher/**'], rules: restrictImports(deepImports, { group: ['@magplay/*'], message: 'magdex and title-matcher must not depend on magplay.' }) },
  { files: ['apps/client/**/*.test.{js,ts}'], rules: restrictImports(deepImports, serverOnly) },
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      // The node:test runner tracks the promises test() and describe() return
      '@typescript-eslint/no-floating-promises': ['error', {
        allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['test', 'describe', 'it', 'suite'] }],
      }],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/restrict-plus-operands': 'error',
      '@typescript-eslint/no-unnecessary-type-conversion': 'error',
      '@typescript-eslint/use-unknown-in-catch-callback-variable': 'error',
    },
  }
)
