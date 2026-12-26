import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-unsafe-webview-eval';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-unsafe-webview-eval', ruleModule, {
  valid: [
    {
      code: 'webViewRef.current?.injectJavaScript("window.ready = true;");',
    },
    {
      code: 'webView.injectJavaScript(`window.ready = true;`);',
    },
    {
      code: 'webView.injectJavaScript(`window.setToken(${JSON.stringify(token)});`);',
    },
    {
      code: 'webView.injectJavaScript("window.setVal(" + JSON.stringify(val) + ");");',
    },
    {
      code: 'const injectScript = (script: string) => { webViewRef.current?.injectJavaScript(script); }; injectScript("window.ready = true;");',
    },
    {
      code: 'const STATIC_JS = "window.ready = true;"; webView.injectJavaScript(STATIC_JS);',
    },
    {
      code: 'webView.injectJavaScript("window.a = 1;" + "window.b = 2;");',
    },
    {
      code: '<WebView injectedJavaScript="window.ready = true;" />',
    },
    {
      code: '<WebView injectedJavaScript={`window.init(${JSON.stringify(cfg)});`} />',
    },
  ],
  invalid: [
    {
      code: 'webView.injectJavaScript(`window.setToken(${token});`);',
      errors: [{ messageId: 'unsafeWebviewEval' }],
    },
    {
      code: 'webViewRef.current?.injectJavaScript(`fill(${JSON.stringify(id)}, ${rawValue});`);',
      errors: [{ messageId: 'unsafeWebviewEval' }],
    },
    {
      code: 'webView.injectJavaScript("window.user = \'" + userInput + "\';");',
      errors: [{ messageId: 'unsafeWebviewEval' }],
    },
    {
      code: 'injectJavaScript("run(" + cmd + ")");',
      errors: [{ messageId: 'unsafeWebviewEval' }],
    },
    {
      code: 'const badScript = `window.run(${userInput})`; webView.injectJavaScript(badScript);',
      errors: [{ messageId: 'unsafeWebviewEval' }],
    },
    {
      code: 'webView.injectJavaScript(buildUserScript(input));',
      errors: [{ messageId: 'unsafeWebviewEval' }],
    },
    {
      code: 'webView.injectJavaScript(`eval(${JSON.stringify(payload)})`);',
      errors: [{ messageId: 'unsafeWebviewEval' }],
    },
    {
      code: 'eval(`run(${JSON.stringify(x)})`);',
      errors: [{ messageId: 'unsafeWebviewEval' }],
    },
    {
      code: '<WebView injectedJavaScript={dynamicScript} />',
      errors: [{ messageId: 'unsafeWebviewEval' }],
    },
    {
      code: '<WebView injectedJavaScript={`window.x = ${userVal};`} />',
      errors: [{ messageId: 'unsafeWebviewEval' }],
    },
  ],
});
