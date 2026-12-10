/**
 * ESLint flat config (#148).
 *
 * Minimal gate: react-hooks/rules-of-hooks as an error so hook calls inside
 * plain callbacks (e.g. useMemo inside a FlatList renderItem) fail the build
 * instead of crashing the app at runtime with "Invalid hook call".
 * exhaustive-deps stays a warning by design - informational, never blocking.
 */
const reactHooks = require('eslint-plugin-react-hooks');
const tsParser = require('@typescript-eslint/parser');
const tsPlugin = require('@typescript-eslint/eslint-plugin');
const velaPlugin = require('./eslint-rules');

// Architecture lint gates (rounds 1-11). These run at edit time, before tests.
// Each rule has exactly one canonical owner file; see docs/adr/0006..0011.
const singleOwnerFunctions = [
  'formatTimestamp', // utils/date.ts
  'normalizeBaseUrl', // utils/url.ts
  'nowMs', // utils/monotonicClock.ts
  'fetchWithTimeout', // utils/fetchWithTimeout.ts
];

module.exports = [
  {
    ignores: [
      'node_modules/**',
      'android/**',
      '.expo/**',
      'graphify-out/**',
      'coverage/**',
      'assets/**',
    ],
  },
  {
    files: ['**/*.{js,jsx,ts,tsx}'],
    languageOptions: {
      // TS/TSX files cannot be parsed by espree.
      parser: tsParser,
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    plugins: {
      'react-hooks': reactHooks,
      '@typescript-eslint': tsPlugin,
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'no-debugger': 'error',
      'no-duplicate-case': 'error',
      'no-unreachable': 'error',
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-implied-eval': 'error',
      'no-empty': ['error', { allowEmptyCatch: false }],
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-expect-error': 'allow-with-description',
          minimumDescriptionLength: 20,
        },
      ],
    },
  },
  {
    // Architecture invariants as lint rules: one canonical owner per pattern.
    // All selectors must live in ONE rule object — ESLint merges repeated
    // rule names across config blocks, so separate blocks would shadow each other.
    files: ['**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...singleOwnerFunctions.map((name) => ({
          selector: `FunctionDeclaration[id.name='${name}']`,
          message: `Define ${name} once in its canonical utils module.`,
        })),
        {
          selector: "Literal[value='xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx']",
          message: 'Use generateUuidV4 from utils/uuid instead.',
        },
        {
          selector: "FunctionDeclaration[id.name='generateUUID']",
          message: 'Use generateUuidV4 from utils/uuid instead.',
        },
        {
          selector:
            "MemberExpression[object.object.name='process'][object.property.name='env'][property.name='EXPO_PUBLIC_E2E']",
          message: 'Read the E2E flag from utils/e2eConfig instead.',
        },
        {
          selector: "CallExpression[callee.name='fetch']",
          message: 'Use fetchWithTimeout from utils/fetchWithTimeout instead of raw fetch.',
        },
      ],
    },
  },
  {
    files: ['{app,components,hooks,store,utils,db,types,modules}/**/*.{ts,tsx,js,jsx}'],
    rules: {
      complexity: ['warn', 15],
      'max-lines-per-function': ['warn', { max: 80, skipBlankLines: true, skipComments: true }],
    },
  },
  {
    files: ['{app,components,hooks,store,utils,db,types,modules}/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: __dirname,
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
    },
    rules: {
      '@typescript-eslint/no-floating-promises': ['warn', { ignoreVoid: false }],
      '@typescript-eslint/no-misused-promises': [
        'warn',
        { checksVoidReturn: { attributes: false } },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unsafe-assignment': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      '@typescript-eslint/no-unsafe-call': 'warn',
      '@typescript-eslint/no-unsafe-member-access': 'warn',
      '@typescript-eslint/no-unsafe-return': 'warn',
      '@typescript-eslint/consistent-type-assertions': [
        'warn',
        { assertionStyle: 'as', objectLiteralTypeAssertions: 'never' },
      ],
    },
  },
  {
    files: [
      '**/__tests__/**',
      '**/e2e/**',
      '**/*.{test,spec}.{ts,tsx,js,jsx}',
      '**/*.eval.ts',
      '**/*.{js,jsx,mjs,cjs}',
      '**/*.config.{js,ts}',
      'jest.setup.js',
      'scripts/**',
    ],
    languageOptions: {
      parserOptions: {
        projectService: false,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'off',
      '@typescript-eslint/no-misused-promises': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/consistent-type-assertions': 'off',
    },
  },
  {
    files: ['{app,components,hooks,store,utils,db,types,modules}/**/*.{ts,tsx,js,jsx}'],
    plugins: {
      vela: velaPlugin,
    },
    rules: {
      'vela/no-comments': 'error',
    },
  },
  {
    // Tests and e2e fixtures legitimately set env flags and define local
    // helpers; the architecture guards above are for production code.
    files: ['**/__tests__/**', '**/e2e/**', '**/*.{test,spec}.{ts,tsx,js,jsx}', '**/*.eval.ts'],
    rules: { 'no-restricted-syntax': 'off', 'vela/no-comments': 'off' },
  },
];
