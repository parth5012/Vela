import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/require-tabular-nums-metrics';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('require-tabular-nums-metrics', ruleModule, {
  valid: [
    {
      code: `<Text style={{ fontVariant: ['tabular-nums'] }}>{formatDuration(elapsedMs)}</Text>`,
    },
    {
      code: `
        const styles = StyleSheet.create({
          metric: { fontVariant: ['tabular-nums'] },
        });
        const ViewRow = () => <Text style={styles.metric}>{formatRate(tps)}</Text>;
      `,
    },
    {
      code: `<MetricValue><Text>{formatCount(total)}</Text></MetricValue>`,
    },
    {
      code: `<StatRow><Text>{tokensPerSec}</Text></StatRow>`,
    },
    {
      code: `<Text style={styles.plain}>Hello {username}</Text>`,
    },
    {
      code: `<Text style={{ fontVariant: ['tabular-nums'] }}>{formatBytes(size)}</Text>`,
    },
    {
      code: `<Text style={{ fontVariant: ['tabular-nums'] }}>{formatFps(fps)} {formatMib(mib)}</Text>`,
    },
    {
      code: `<Text style={cond ? { fontVariant: ['tabular-nums'] } : { fontVariant: ['tabular-nums'], color: '#fff' }}>{formatLatency(ms)}</Text>`,
    },
  ],
  invalid: [
    {
      code: `<Text>{formatDuration(elapsedMs)}</Text>`,
      errors: [{ messageId: 'requireTabularNums' }],
    },
    {
      code: `
        const styles = StyleSheet.create({ plain: { fontSize: 14 } });
        const Row = () => <Text style={styles.plain}>{formatRate(tps)}</Text>;
      `,
      errors: [{ messageId: 'requireTabularNums' }],
    },
    {
      code: `<Text style={{ color: '#fff' }}>{benchmarkReport.aggregated.short_chat.medianTtftMs} ms</Text>`,
      errors: [{ messageId: 'requireTabularNums' }],
    },
    {
      code: `<Text>{formatCount(count)} ({overallMedianTokPerSec} tok/s)</Text>`,
      errors: [{ messageId: 'requireTabularNums' }],
    },
    {
      code: `
        const styles = StyleSheet.create({ tabular: { fontVariant: ['tabular-nums'] } });
        const Row = ({ ok }: { ok: boolean }) => <Text style={ok && styles.tabular}>{formatBytes(bytes)}</Text>;
      `,
      errors: [{ messageId: 'requireTabularNums' }],
    },
    {
      code: `<Text>{formatLatency(p95LatencyMs)} ({currentFps} fps)</Text>`,
      errors: [{ messageId: 'requireTabularNums' }],
    },
    {
      code: `<Text>{formatDurationMs(elapsed)}</Text>`,
      errors: [{ messageId: 'requireTabularNums' }],
    },
    {
      code: `<Text>{formatFps(fps)}</Text>`,
      errors: [{ messageId: 'requireTabularNums' }],
    },
    {
      code: `<Text>{formatMib(mib)}</Text>`,
      errors: [{ messageId: 'requireTabularNums' }],
    },
  ],
});
