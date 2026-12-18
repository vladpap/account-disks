// Shared ESLint flat config for the whole pnpm workspace (server/, web/).
// Ruleset choice: typescript-eslint "recommended" (syntactic, no type info)
// plus the base js.configs.recommended. The type-checked preset was tried and
// rejected: it reports 256 errors on the current code (mostly
// no-unnecessary-type-assertion around Drizzle/Zod generics), and fixing them
// would be a large, conflict-prone sweep. The syntactic recommended preset
// catches the common bug classes (unused vars, unsafe any, bad comparisons,
// pointless spreads) with zero style opinions and passes on the current code.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/',
      '**/dist/',
      '**/coverage/',
      // Sibling git worktrees holding other ticket branches (spec 21 uses
      // .worktrees/ for parallel ticket work). They are separate checkouts
      // with their own configs; linting them from the root config reports
      // errors that belong to branches not yet merged here.
      '.worktrees/',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    rules: {
      // Unused function arguments are allowed with a leading underscore;
      // this matches the codebase convention (e.g. _unused test fixtures).
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
);