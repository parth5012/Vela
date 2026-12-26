import fs from 'fs';
import path from 'path';
import { ESLint } from 'eslint';

const velaPlugin = require('../eslint-rules');
const flatConfig = require('../eslint.config.js');
const clientRoot = path.resolve(__dirname, '..');

function buildVirtualLintConfig(configArray: Array<Record<string, unknown>>) {
  return configArray.map((block) => {
    const langOpts = block.languageOptions as Record<string, unknown> | undefined;
    const parserOpts = langOpts?.parserOptions as Record<string, unknown> | undefined;
    const rules = block.rules as Record<string, unknown> | undefined;
    if (parserOpts && 'projectService' in parserOpts) {
      return {
        ...block,
        languageOptions: {
          ...langOpts,
          parserOptions: { ...parserOpts, projectService: false },
        },
        rules: rules
          ? {
              ...rules,
              '@typescript-eslint/no-floating-promises': 'off',
              '@typescript-eslint/no-misused-promises': 'off',
              '@typescript-eslint/no-explicit-any': 'off',
              '@typescript-eslint/no-unsafe-assignment': 'off',
              '@typescript-eslint/no-unsafe-argument': 'off',
              '@typescript-eslint/no-unsafe-call': 'off',
              '@typescript-eslint/no-unsafe-member-access': 'off',
              '@typescript-eslint/no-unsafe-return': 'off',
              '@typescript-eslint/consistent-type-assertions': 'off',
            }
          : undefined,
      };
    }
    return block;
  });
}

describe('ESLint flat config integration & vela rule registry', () => {
  jest.setTimeout(60000);

  const realConfigEslint = new ESLint({
    cwd: clientRoot,
    overrideConfigFile: true,
    overrideConfig: flatConfig,
  });

  const astOnlyEslint = new ESLint({
    cwd: clientRoot,
    overrideConfigFile: true,
    overrideConfig: buildVirtualLintConfig(flatConfig),
  });

  it('exports every rule file in eslint-rules/ from eslint-rules/index.js', () => {
    const ruleFiles = fs
      .readdirSync(path.join(clientRoot, 'eslint-rules'))
      .filter((f) => f.endsWith('.js') && f !== 'index.js')
      .map((f) => f.replace(/\.js$/, ''))
      .sort();

    const exportedRules = Object.keys(velaPlugin.rules).sort();
    expect(exportedRules).toEqual(ruleFiles);
  });

  it('configures every exported vela rule across app/components/styles/perf/plugins/stubs and disables them for tests', async () => {
    const prodPaths = [
      'app/index.tsx',
      'components/perf/PerformanceHud.tsx',
      'styles/indexStyles.ts',
      'perf/harness.ts',
      'plugins/withAbiSplits.js',
      'stubs/llama-rn.web.ts',
    ];
    const testConfig = await realConfigEslint.calculateConfigForFile(
      path.join(clientRoot, '__tests__/synthetic.test.tsx')
    );

    for (const relPath of prodPaths) {
      const prodConfig = await realConfigEslint.calculateConfigForFile(path.join(clientRoot, relPath));
      for (const ruleName of Object.keys(velaPlugin.rules)) {
        const fullId = `vela/${ruleName}`;
        const prodRule = prodConfig.rules[fullId];
        expect(prodRule).toBeDefined();
        const prodSeverity = Array.isArray(prodRule) ? prodRule[0] : prodRule;
        expect([1, 2, 'warn', 'error']).toContain(prodSeverity);
      }
    }

    for (const ruleName of Object.keys(velaPlugin.rules)) {
      const fullId = `vela/${ruleName}`;
      const testRule = testConfig.rules[fullId];
      const testSeverity = Array.isArray(testRule) ? testRule[0] : testRule;
      expect([0, 'off']).toContain(testSeverity);
    }

    const appConfig = await realConfigEslint.calculateConfigForFile(
      path.join(clientRoot, 'app/index.tsx')
    );
    const stylesConfig = await realConfigEslint.calculateConfigForFile(
      path.join(clientRoot, 'styles/indexStyles.ts')
    );
    const perfFileConfig = await realConfigEslint.calculateConfigForFile(
      path.join(clientRoot, 'components/perf/PerformanceHud.tsx')
    );

    const sev = (val: unknown) => (Array.isArray(val) ? val[0] : val);
    expect([2, 'error']).toContain(sev(appConfig.rules['vela/no-comments']));
    expect([1, 'warn']).toContain(sev(stylesConfig.rules['vela/no-comments']));
    expect([2, 'error']).toContain(sev(perfFileConfig.rules['vela/bare-store-selector']));
    expect([2, 'error']).toContain(sev(perfFileConfig.rules['vela/no-raw-clock']));
  });

  it('enforces 100% of exported vela/* rules plus no-restricted-syntax and react-hooks/rules-of-hooks via ESLint', async () => {
    const samples: Array<{ code: string; filePath: string; expectedRule: string }> = [
      {
        filePath: path.join(clientRoot, 'db/syntheticTx.ts'),
        expectedRule: 'vela/await-transaction',
        code: 'export function bad(db: any) { db.transaction(async () => {}); }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticBareStore.tsx'),
        expectedRule: 'vela/bare-store-selector',
        code: 'export function Bad() { return useConfigStore(); }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticCancel.ts'),
        expectedRule: 'vela/cancel-flag-first',
        code: 'let canceled = false;\nexport async function cancel(p: Promise<void>) { await p; canceled = true; }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticEngine.ts'),
        expectedRule: 'vela/engine-metrics-required',
        code: 'export async function bad(streamController: any, id: string, run: any) { await streamController.startStream(id, run); }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticFloating.tsx'),
        expectedRule: 'vela/floating-needs-safe-area',
        code: 'export function Bad() { return <View style={{ position: "absolute", top: 0 }} />; }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticListKey.tsx'),
        expectedRule: 'vela/list-key-not-index',
        code: 'export function Bad({ items }: { items: string[] }) { return <>{items.map((x, idx) => <Text key={idx}>{x}</Text>)}</>; }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticName.ts'),
        expectedRule: 'vela/metric-name-literal',
        code: "import { record } from './metrics';\nexport function bad(dyn: string) { record(dyn, 1); }\n",
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticFetchAlias.ts'),
        expectedRule: 'vela/no-alias-fetch-bypass',
        code: 'export const f = globalThis.fetch;\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticAsyncEffect.tsx'),
        expectedRule: 'vela/no-async-use-effect',
        code: 'import { useEffect } from "react";\nexport function Bad() { useEffect(async () => { await Promise.resolve(); }, []); return null; }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticCard.tsx'),
        expectedRule: 'vela/no-card-in-card',
        code: 'export function Bad() { return <Card><Card><Text>nested</Text></Card></Card>; }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticFinally.ts'),
        expectedRule: 'vela/no-catch-in-finally',
        code: 'export async function bad(p: Promise<void>, c: () => Promise<void>) { try { await p; } finally { await c().catch(() => {}); } }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticComment.ts'),
        expectedRule: 'vela/no-comments',
        code: '// disallowed comment\nexport const x = 1;\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticConsole.tsx'),
        expectedRule: 'vela/no-console-in-ui',
        code: 'export function Bad() { console.log("hi"); return null; }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticEmptyCatch.ts'),
        expectedRule: 'vela/no-empty-catch-on-io',
        code: 'import AsyncStorage from "@react-native-async-storage/async-storage";\nexport function bad() { return AsyncStorage.setItem("k", "v").catch(() => {}); }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticMetric.ts'),
        expectedRule: 'vela/no-fabricated-metric',
        code: 'export function readTtft(ttftMs: number | null) { return { ttftMs: ttftMs || 150 }; }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticLiveRegion.tsx'),
        expectedRule: 'vela/no-frequent-live-region',
        code: 'export function Bad({ fps }: { fps: number }) { return <Text accessibilityLiveRegion="polite">{fps}</Text>; }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticColor.tsx'),
        expectedRule: 'vela/no-hardcoded-color',
        code: 'export function Bad() { return <View style={{ backgroundColor: "#ffffff" }} />; }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticFontSize.tsx'),
        expectedRule: 'vela/no-hardcoded-font-size',
        code: 'export function Bad() { return <Text style={{ fontSize: 16 }}>hi</Text>; }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticMemoItem.tsx'),
        expectedRule: 'vela/no-inline-style-in-memo-item',
        code: 'import React from "react";\nexport const Row = React.memo(function Row() { return <View style={{ padding: 8 }} />; });\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticDate.ts'),
        expectedRule: 'vela/no-naive-date-parse',
        code: 'export const t = Date.parse("2026-01-01");\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticNestedPressable.tsx'),
        expectedRule: 'vela/no-nested-pressable',
        code: 'export function Bad() { return <Pressable accessibilityRole="button" onPress={() => {}}><Pressable accessibilityRole="button" onPress={() => {}}><Text>x</Text></Pressable></Pressable>; }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticFs.ts'),
        expectedRule: 'vela/no-path-traversal-fs',
        code: 'export function bad(FileSystem: any, name: string) { return FileSystem.readAsStringAsync(`${FileSystem.documentDirectory}${name}`); }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticChunk.ts'),
        expectedRule: 'vela/no-per-chunk-metric',
        code: "import { record } from './metrics';\nexport function onToken(tok: string) { record('chat.chunk', tok.length); }\n",
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticClock.ts'),
        expectedRule: 'vela/no-raw-clock',
        code: 'export const t = performance.now();\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticJson.ts'),
        expectedRule: 'vela/no-raw-json-parse',
        code: 'export function parseRaw(s: string) { return JSON.parse(s) as unknown; }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticScrollMap.tsx'),
        expectedRule: 'vela/no-scrollview-map',
        code: 'export function Bad({ items }: { items: string[] }) { return <ScrollView>{items.map((x) => <Text key={x}>{x}</Text>)}</ScrollView>; }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticSec.ts'),
        expectedRule: 'vela/no-secret-in-async-storage',
        code: "import AsyncStorage from '@react-native-async-storage/async-storage';\nexport async function bad(k: string) { await AsyncStorage.setItem('user_api_token', k); }\n",
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticSecretMetric.ts'),
        expectedRule: 'vela/no-secret-in-metric',
        code: "import { counter } from './metrics';\nexport function bad(apiKey: string) { counter('auth.' + apiKey).inc(); }\n",
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticMetricsArr.ts'),
        expectedRule: 'vela/no-unbounded-metric-array',
        code: 'const arr: number[] = [];\nexport function pushVal(v: number) { arr.push(v); }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticAnimDuration.tsx'),
        expectedRule: 'vela/no-unbudgeted-animated-duration',
        code: 'export function run(Animated: any, v: any) { Animated.timing(v, { toValue: 1, duration: 900, useNativeDriver: true }).start(); }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticUncleanedListener.tsx'),
        expectedRule: 'vela/no-uncleaned-listener',
        code: 'import { useEffect } from "react";\nexport function Bad() { useEffect(() => { AppState.addEventListener("change", () => {}); }, []); return null; }\n',
      },
      {
        filePath: path.join(clientRoot, 'db/syntheticSqliteRaw.ts'),
        expectedRule: 'vela/no-unsafe-sqlite-raw',
        code: 'export function bad(expoDb: any, id: string) { expoDb.execSync(`DELETE FROM t WHERE id = ${id}`); }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticWebview.tsx'),
        expectedRule: 'vela/no-unsafe-webview-eval',
        code: 'export function bad(webView: any, s: string) { webView.injectJavaScript(s); }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticLinking.tsx'),
        expectedRule: 'vela/no-unvalidated-linking',
        code: 'export async function bad(Linking: any, url: string) { await Linking.openURL(url); }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticInputA11y.tsx'),
        expectedRule: 'vela/require-a11y-input',
        code: 'export function Bad() { return <TextInput value="x" />; }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticPressableA11y.tsx'),
        expectedRule: 'vela/require-a11y-pressable',
        code: 'export function Bad() { return <Pressable onPress={() => {}}><Text>Go</Text></Pressable>; }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticMotionLoop.tsx'),
        expectedRule: 'vela/require-reduced-motion-loop',
        code: 'export function run(Animated: any, v: any) { Animated.loop(Animated.timing(v, { toValue: 1, useNativeDriver: true })).start(); }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticSignal.ts'),
        expectedRule: 'vela/require-signal-forward',
        code: 'export async function req(fetchWithTimeout: any, opts: { signal?: AbortSignal }) { return fetchWithTimeout("/a", { timeoutMs: 1000 }); }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticTabular.tsx'),
        expectedRule: 'vela/require-tabular-nums-metrics',
        code: 'export function Bad({ elapsed }: { elapsed: number }) { return <Text>{formatDurationMs(elapsed)}</Text>; }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticListRender.tsx'),
        expectedRule: 'vela/stabilize-list-render-item',
        code: 'export function Bad({ data }: { data: string[] }) { return <FlatList data={data} renderItem={({ item }) => <Text>{item}</Text>} />; }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticFetchDirect.ts'),
        expectedRule: 'no-restricted-syntax',
        code: 'export function bad() { return globalThis.fetch("/api"); }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticWindowFetch.ts'),
        expectedRule: 'no-restricted-syntax',
        code: 'export function bad() { return window.fetch("/api"); }\n',
      },
      {
        filePath: path.join(clientRoot, 'utils/syntheticOwner.ts'),
        expectedRule: 'no-restricted-syntax',
        code: 'export function nowMs() { return 0; }\n',
      },
      {
        filePath: path.join(clientRoot, 'components/SyntheticHooks.tsx'),
        expectedRule: 'react-hooks/rules-of-hooks',
        code: 'import { useState } from "react";\nexport function Bad({ items }: { items: number[] }) { return items.map((n) => { const [v] = useState(n); return v; }); }\n',
      },
    ];

    const coveredVelaRules = new Set(
      samples.filter((s) => s.expectedRule.startsWith('vela/')).map((s) => s.expectedRule.replace(/^vela\//, ''))
    );
    expect([...coveredVelaRules].sort()).toEqual(Object.keys(velaPlugin.rules).sort());

    for (const sample of samples) {
      const [res] = await astOnlyEslint.lintText(sample.code, { filePath: sample.filePath });
      const ruleIds = res.messages.map((m) => m.ruleId);
      expect(ruleIds).toContain(sample.expectedRule);
    }
  });

  it('keeps eslint-suppressions.json valid, pointing to real files and known rules', () => {
    const suppressionsPath = path.join(clientRoot, 'eslint-suppressions.json');
    expect(fs.existsSync(suppressionsPath)).toBe(true);
    const raw = JSON.parse(fs.readFileSync(suppressionsPath, 'utf8')) as Record<
      string,
      Record<string, { count: number }>
    >;
    const knownVelaRules = new Set(Object.keys(velaPlugin.rules).map((r) => `vela/${r}`));

    for (const [relFile, ruleMap] of Object.entries(raw)) {
      expect(fs.existsSync(path.join(clientRoot, relFile))).toBe(true);
      for (const [ruleId, meta] of Object.entries(ruleMap)) {
        expect(meta.count).toBeGreaterThan(0);
        if (ruleId.startsWith('vela/')) {
          expect(knownVelaRules.has(ruleId)).toBe(true);
        }
      }
    }
  });
});
