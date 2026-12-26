import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-path-traversal-fs';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-path-traversal-fs', ruleModule, {
  valid: [
    {
      code: 'async function ensureDir() { const dir = `${FileSystem.documentDirectory}models/`; await FileSystem.makeDirectoryAsync(dir, { intermediates: true }); }',
    },
    {
      code: 'async function writeSafe(name: string, data: string) { const safe = sanitizeFilename(name); await FileSystem.writeAsStringAsync(`${FileSystem.documentDirectory}${safe}`, data); }',
    },
    {
      code: 'async function readSafe(fileName: string) { const base = fileName.split(/[/\\\\]/).pop() || "file"; return FileSystem.readAsStringAsync(`${FileSystem.cacheDirectory}${base}`); }',
    },
    {
      code: 'async function deleteSafe(fileName: string) { const clean = fileName.replace(/\\.\\./g, ""); await FileSystem.deleteAsync(`${FileSystem.documentDirectory}${clean}`); }',
    },
    {
      code: 'async function removeExisting(uri: string) { await FileSystem.deleteAsync(uri, { idempotent: true }); }',
    },
    {
      code: 'async function writeNumeric(payload: string) { const fileUri = `${FileSystem.cacheDirectory}img_${Date.now()}.png`; await FileSystem.writeAsStringAsync(fileUri, `raw ${payload}`); }',
    },
    {
      code: 'async function writeCleanSegment(title: string) { const clean = title.replace(/[^a-z0-9_-]/gi, "_"); await FileSystem.writeAsStringAsync(`${FileSystem.cacheDirectory}${clean}.md`, "ok"); }',
    },
    {
      code: 'async function getModelDir(format: SupportedModelFormat) { return `${FileSystem.documentDirectory}models/${format}/`; }',
    },
  ],
  invalid: [
    {
      code: 'async function readUnsafe(name: string) { return FileSystem.readAsStringAsync(`${FileSystem.documentDirectory}${name}`); }',
      errors: [{ messageId: 'pathTraversalFs' }],
    },
    {
      code: 'async function buildPath(name: string) { const target = `${FileSystem.cacheDirectory}uploads/${name}`; return target; }',
      errors: [{ messageId: 'pathTraversalFs' }],
    },
    {
      code: 'async function copyUnsafe(baseDir: string, name: string) { await FileSystem.copyAsync({ from: `${baseDir}/${name}`, to: "dest" }); }',
      errors: [{ messageId: 'pathTraversalFs' }],
    },
    {
      code: 'async function naiveReplace(name: string) { const bad = name.replace(/[^a-z0-9._-]/gi, "_"); await FileSystem.writeAsStringAsync(`${FileSystem.documentDirectory}${bad}`, "x"); }',
      errors: [{ messageId: 'pathTraversalFs' }],
    },
    {
      code: 'async function varPath(name: string) { const p = `${dir}/${name}`; await FileSystem.deleteAsync(p); }',
      errors: [{ messageId: 'pathTraversalFs' }],
    },
    {
      code: 'async function outerScopePath(dir: string, name: string) { const p = `${dir}/${name}`; async function run() { await FileSystem.deleteAsync(p); } return run(); }',
      errors: [{ messageId: 'pathTraversalFs' }],
    },
    {
      code: 'async function sanitizeAfterSink(name: string) { await FileSystem.readAsStringAsync(`${FileSystem.documentDirectory}${name}`); const s = sanitizeFilename(name); return s; }',
      errors: [{ messageId: 'pathTraversalFs' }],
    },
    {
      code: 'async function unrelatedSanitize(name: string, other: string) { const s = sanitizeFilename(other); await FileSystem.readAsStringAsync(`${FileSystem.documentDirectory}${name}`); return s; }',
      errors: [{ messageId: 'pathTraversalFs' }],
    },
  ],
});
