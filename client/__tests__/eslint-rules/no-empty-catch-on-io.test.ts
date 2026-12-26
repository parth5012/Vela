import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-empty-catch-on-io';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-empty-catch-on-io', ruleModule, {
  valid: [
    {
      code: `AsyncStorage.setItem('key', 'val').catch((err) => reportError(err));`,
    },
    {
      code: `saveThread(thread).catch((err) => console.warn('save failed', err));`,
    },
    {
      code: `reader.cancel().catch(() => {});`,
    },
    {
      code: `try { JSON.parse(raw); } catch { /* intentional non-IO fallback */ }`,
    },
    {
      code: `try { await AsyncStorage.setItem('k', 'v'); } catch (err) { console.warn(err); }`,
    },
  ],
  invalid: [
    {
      code: `AsyncStorage.setItem('key', 'val').catch(() => {});`,
      errors: [{ messageId: 'noEmptyCatchOnIo' }],
    },
    {
      code: `SecureStore.deleteItemAsync('token').catch(() => undefined);`,
      errors: [{ messageId: 'noEmptyCatchOnIo' }],
    },
    {
      code: `db.delete(threads).where(eq(threads.id, id)).catch(() => {});`,
      errors: [{ messageId: 'noEmptyCatchOnIo' }],
    },
    {
      code: `saveMessage(threadId, msg).catch(() => {});`,
      errors: [{ messageId: 'noEmptyCatchOnIo' }],
    },
    {
      code: `fetchThreads().catch(() => undefined);`,
      errors: [{ messageId: 'noEmptyCatchOnIo' }],
    },
    {
      code: `syncMessages().catch(function () {});`,
      errors: [{ messageId: 'noEmptyCatchOnIo' }],
    },
    {
      code: `fetchConfig().catch(() => null);`,
      errors: [{ messageId: 'noEmptyCatchOnIo' }],
    },
    {
      code: `FileSystem.deleteAsync(uri).catch(() => false);`,
      errors: [{ messageId: 'noEmptyCatchOnIo' }],
    },
    {
      code: `expoDb.getAllAsync('SELECT 1').catch(() => []);`,
      errors: [{ messageId: 'noEmptyCatchOnIo' }],
    },
    {
      code: `try { await FileSystem.writeAsStringAsync(p, d); } catch { /* ignore */ }`,
      errors: [{ messageId: 'noEmptyCatchOnIo' }],
    },
  ],
});
