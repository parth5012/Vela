import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-unsafe-sqlite-raw';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-unsafe-sqlite-raw', ruleModule, {
  valid: [
    {
      code: `expoDb.execSync('PRAGMA foreign_keys = ON;');`,
    },
    {
      code: `expoDb.execSync(\`CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY);\`);`,
    },
    {
      code: `expoDb.getAllSync('SELECT * FROM agents WHERE id = ?', [id]);`,
    },
    {
      code: `export function query(sql: string, params: unknown[]) { return expoDb.getAllSync(sql, params); }`,
    },
    {
      code: `db.select().from(t).orderBy(desc(sql\`rowid\`));`,
    },
  ],
  invalid: [
    {
      code: `expoDb.execSync(\`DELETE FROM threads WHERE id = '\${threadId}'\`);`,
      errors: [{ messageId: 'unsafeSqliteRaw' }],
    },
    {
      code: `expoDb.runSync('DELETE FROM threads WHERE id = ' + threadId);`,
      errors: [{ messageId: 'unsafeSqliteRaw' }],
    },
    {
      code: `const q = \`SELECT * FROM msgs WHERE thread_id = \${id}\`; expoDb.getAllSync(q);`,
      errors: [{ messageId: 'unsafeSqliteRaw' }],
    },
    {
      code: `sqliteDb.getFirstSync(\`SELECT * FROM kv WHERE key = \${key}\`);`,
      errors: [{ messageId: 'unsafeSqliteRaw' }],
    },
    {
      code: `db.execute(sql.raw(\`SELECT * FROM t WHERE name = \${name}\`));`,
      errors: [{ messageId: 'unsafeSqliteRaw' }],
    },
  ],
});
