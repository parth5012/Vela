import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/await-transaction';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('await-transaction', ruleModule, {
  valid: [
    {
      code: 'async function saveAll(db: any) { await db.transaction(async (tx: any) => { await tx.insert(); }); }',
    },
    {
      code: 'function runTx(db: any) { return (db as any).transaction(async () => {}); }',
    },
    {
      code: 'async function runAssigned(db: any) { const txPromise = db?.transaction(async () => {}); await txPromise; }',
    },
    {
      code: 'async function runLoop(db: any, items: string[]) { for (const item of items) { await db.transaction(async (tx: any) => tx.save(item)); } }',
    },
    {
      code: 'async function runAll(db: any, items: string[]) { await Promise.all(items.map((item) => db.transaction(async () => item))); }',
    },
    {
      code: 'function recordBilling(payment: any) { payment.transaction("charge"); }',
    },
  ],
  invalid: [
    {
      code: 'async function saveAll(db: any) { db.transaction(async (tx: any) => { await tx.insert(); }); }',
      errors: [{ messageId: 'awaitTransaction' }],
    },
    {
      code: 'function saveVoid(db: any) { void db.transaction(async () => {}); }',
      errors: [{ messageId: 'awaitTransaction' }],
    },
    {
      code: 'function saveChained(db: any) { db.transaction(async () => {}).catch(() => {}); }',
      errors: [{ messageId: 'awaitTransaction' }],
    },
    {
      code: 'async function saveUnawaitedVar(db: any) { const tx = db.transaction(async () => {}); }',
      errors: [{ messageId: 'awaitTransaction' }],
    },
    {
      code: 'async function saveEach(db: any, items: string[]) { items.forEach(async (item) => { await db.transaction(async () => item); }); }',
      errors: [{ messageId: 'noTransactionInForEach' }],
    },
  ],
});
