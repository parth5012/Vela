import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-secret-in-async-storage';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-secret-in-async-storage', ruleModule, {
  valid: [
    {
      code: 'await AsyncStorage.setItem("vela_metrics_v1", payload);',
    },
    {
      code: 'await AsyncStorage.getItem("last_sync_cursor");',
    },
    {
      code: 'await AsyncStorage.multiSet([["theme", "dark"], ["locale", "en"]]);',
    },
    {
      code: 'await AsyncStorage.multiGet(["theme", "locale"]);',
    },
    {
      code: 'await AsyncStorage.getItem("cookie_sync_consented");',
    },
    {
      code: 'await SecureStore.setItemAsync("vela_api_key", value);',
    },
  ],
  invalid: [
    {
      code: 'await AsyncStorage.setItem("openai_api_key", key);',
      errors: [{ messageId: 'noSecretInAsyncStorage' }],
    },
    {
      code: 'await AsyncStorage.getItem("authToken");',
      errors: [{ messageId: 'noSecretInAsyncStorage' }],
    },
    {
      code: 'await AsyncStorage.setItem(`user_secret_${id}`, val);',
      errors: [{ messageId: 'noSecretInAsyncStorage' }],
    },
    {
      code: 'await AsyncStorage?.multiSet([["ok_key", "1"], ["db_password", pw]]);',
      errors: [{ messageId: 'noSecretInAsyncStorage' }],
    },
    {
      code: 'await AsyncStorage.multiGet(["theme", "bearer_token"]);',
      errors: [{ messageId: 'noSecretInAsyncStorage' }],
    },
    {
      code: 'await AsyncStorage.mergeItem("user_jwt", val);',
      errors: [{ messageId: 'noSecretInAsyncStorage' }],
    },
    {
      code: 'await AsyncStorage.multiMerge([["session_cookie", val]]);',
      errors: [{ messageId: 'noSecretInAsyncStorage' }],
    },
    {
      code: 'const STORAGE_KEY = "private_key"; await AsyncStorage.setItem(STORAGE_KEY, pem);',
      errors: [{ messageId: 'noSecretInAsyncStorage' }],
    },
    {
      code: 'let STORAGE_KEY = "private_key"; await AsyncStorage.setItem(STORAGE_KEY, pem);',
      errors: [{ messageId: 'noSecretInAsyncStorage' }],
    },
    {
      code: 'const KEYS = { token: "access_token" }; await AsyncStorage.setItem(KEYS.token, v);',
      errors: [{ messageId: 'noSecretInAsyncStorage' }],
    },
    {
      code: 'await AsyncStorage.getItem("oauth_credential");',
      errors: [{ messageId: 'noSecretInAsyncStorage' }],
    },
  ],
});
