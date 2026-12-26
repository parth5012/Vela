import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-unvalidated-linking';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-unvalidated-linking', ruleModule, {
  valid: [
    {
      code: 'async function openUrl(url: string) { const parsed = new URL(url); if (parsed.protocol === "https:") await Linking.openURL(url); }',
    },
    {
      code: 'const open = (url: string) => { if (url.startsWith("https://")) { Linking.openURL(url); } };',
    },
    {
      code: 'function openSafe(url: string) { if (!ALLOWED_SCHEMES.includes(url.split(":")[0])) return; Linking.openURL(url); }',
    },
    {
      code: 'function handlePress(url: string) { if (isSafeUrl(url)) { Linking.openURL(url); } }',
    },
    {
      code: 'const DOCS = "https://support.google.com/accounts"; function help() { Linking.openURL(DOCS); Linking.openURL("https://example.com"); }',
    },
    {
      code: 'async function openBrowser(url: string) { if (!url.startsWith("https://") && !url.startsWith("http://")) return; await WebBrowser.openBrowserAsync(url); }',
    },
    {
      code: 'function navWeb(authUrl: string) { if (!authUrl.startsWith("https://")) return; window.location.href = authUrl; }',
    },
    {
      code: 'async function checkCanOpen(url: string) { if (new URL(url).protocol === "https:") return Linking.canOpenURL(url); }',
    },
  ],
  invalid: [
    {
      code: 'async function handlePress(url: string) { await Linking.openURL(url); }',
      errors: [{ messageId: 'unvalidatedLinking' }],
    },
    {
      code: 'const onPress = () => { Linking?.openURL(src.url); };',
      errors: [{ messageId: 'unvalidatedLinking' }],
    },
    {
      code: 'function openBad() { Linking.openURL("javascript:alert(1)"); }',
      errors: [{ messageId: 'unvalidatedLinking' }],
    },
    {
      code: 'function badOrder(url: string) { Linking.openURL(url); return new URL(url); }',
      errors: [{ messageId: 'unvalidatedLinking' }],
    },
    {
      code: 'function helper(url: string) { return isSafeUrl(url); } function open(url: string) { Linking.openURL(url); }',
      errors: [{ messageId: 'unvalidatedLinking' }],
    },
    {
      code: 'function urlOnlyNoProtocol(url: string) { const parsed = new URL(url); Linking.openURL(url); }',
      errors: [{ messageId: 'unvalidatedLinking' }],
    },
    {
      code: 'function siblingCheck(url: string, other: string) { if (other.startsWith("https://")) { console.log(other); } Linking.openURL(url); }',
      errors: [{ messageId: 'unvalidatedLinking' }],
    },
    {
      code: 'function nonExitingSibling(url: string) { if (url.startsWith("https://")) { console.log("ok"); } Linking.openURL(url); }',
      errors: [{ messageId: 'unvalidatedLinking' }],
    },
    {
      code: 'async function badBrowser(url: string) { await WebBrowser.openBrowserAsync(url); }',
      errors: [{ messageId: 'unvalidatedLinking' }],
    },
    {
      code: 'async function badCanOpen(url: string) { return Linking.canOpenURL(url); }',
      errors: [{ messageId: 'unvalidatedLinking' }],
    },
    {
      code: 'function badLocation(url: string) { window.location.href = url; }',
      errors: [{ messageId: 'unvalidatedLinking' }],
    },
  ],
});
