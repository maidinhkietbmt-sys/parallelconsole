import js from '@eslint/js';
import globals from 'globals';

// Correctness rules only; no formatting rules, to avoid churn.
export default [
  { ignores: ['node_modules/**', '.parallel-ai-console/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: { ...globals.node } },
    rules: { 'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }], 'no-control-regex': 'off' },
  },
  {
    files: ['public/**/*.js'],
    languageOptions: { globals: { ...globals.browser, Terminal: 'readonly', FitAddon: 'readonly' } },
  },
];
