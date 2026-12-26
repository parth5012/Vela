jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import AsyncStorage from '@react-native-async-storage/async-storage';
import { METRICS_STORAGE_KEY, counter, flush, reset, snapshot, toJSON } from '../utils/metrics';
import { redactSecrets } from '../utils/metricsCatalog';
import { formatMetricsReportMarkdown } from '../utils/metricsFormat';
import { startTurn } from '../utils/chatTurnMetrics';

describe('metrics privacy and secret redaction', () => {
  const FAKE_OPENAI_KEY = 'sk-proj-fakekey9876543210xyz';
  const FAKE_GOOGLE_KEY = 'AIzaSyFakeGoogleApiKey123456789';
  const FAKE_GROQ_KEY = 'gsk_FakeGroqApiKey123456789';
  const FAKE_BEARER_TOKEN = 'vela-secret-bearer-token-99999';
  const FAKE_QUERY_SECRET = 'superSecretQueryValue777';

  beforeEach(() => {
    reset();
  });

  it('never leaks fake API keys or Bearer tokens into metrics.toJSON()', () => {
    counter(`net.other.Bearer ${FAKE_BEARER_TOKEN}`).inc();
    counter(`provider.${FAKE_OPENAI_KEY}`).inc();
    counter(`google.${FAKE_GOOGLE_KEY}`).inc();
    counter(`groq.${FAKE_GROQ_KEY}`).inc();
    counter(`https://user:pass@api.vela.test/v1?api_key=${FAKE_QUERY_SECRET}`).inc();

    const json = toJSON();
    expect(json).not.toContain(FAKE_OPENAI_KEY);
    expect(json).not.toContain(FAKE_GOOGLE_KEY);
    expect(json).not.toContain(FAKE_GROQ_KEY);
    expect(json).not.toContain(FAKE_BEARER_TOKEN);
    expect(json).not.toContain(FAKE_QUERY_SECRET);
    expect(json).not.toContain(':pass@');
    expect(json).toContain('[REDACTED]');
  });

  it('never leaks fake API keys into formatMetricsReportMarkdown() or ChatTurnMetrics', () => {
    const turn = startTurn({
      messageId: 'm-priv',
      threadId: 't-priv',
      engine: 'cloud',
      provider: `Bearer ${FAKE_BEARER_TOKEN}`,
      model: FAKE_OPENAI_KEY,
    });
    turn.setErrorClass(`Auth failed with ${FAKE_GOOGLE_KEY} and ${FAKE_GROQ_KEY}`);
    const finalizedTurn = turn.finish('error');

    expect(finalizedTurn.errorClass).not.toContain(FAKE_GOOGLE_KEY);
    expect(finalizedTurn.errorClass).not.toContain(FAKE_GROQ_KEY);
    expect(finalizedTurn.provider).not.toContain(FAKE_BEARER_TOKEN);
    expect(finalizedTurn.model).not.toContain(FAKE_OPENAI_KEY);

    const md = formatMetricsReportMarkdown({
      snapshot: snapshot(),
      turns: [finalizedTurn],
      health: {
        ok: false,
        latencyMs: 250,
        error: `GET https://node.vela.test/health?api_key=${FAKE_QUERY_SECRET} failed with Bearer ${FAKE_BEARER_TOKEN}`,
      },
      environment: {
        platform: 'android',
        apiKey: FAKE_OPENAI_KEY,
        authToken: FAKE_BEARER_TOKEN,
      },
    });

    expect(md).not.toContain(FAKE_OPENAI_KEY);
    expect(md).not.toContain(FAKE_GOOGLE_KEY);
    expect(md).not.toContain(FAKE_GROQ_KEY);
    expect(md).not.toContain(FAKE_BEARER_TOKEN);
    expect(md).not.toContain(FAKE_QUERY_SECRET);
    expect(md).not.toContain('apiKey');
    expect(md).not.toContain('authToken');
    expect(md).toContain('platform: android');
  });

  it('redacts secrets before persisting in flush() and handles JSON/wss payloads in redactSecrets()', async () => {
    counter(`provider.${FAKE_OPENAI_KEY}`).inc();
    counter(`wss://alice:supersecret@ws.vela.test/stream?token=${FAKE_QUERY_SECRET}`).inc();

    await flush();
    const persisted = await AsyncStorage.getItem(METRICS_STORAGE_KEY);
    expect(persisted).not.toBeNull();
    expect(persisted).not.toContain(FAKE_OPENAI_KEY);
    expect(persisted).not.toContain(FAKE_QUERY_SECRET);
    expect(persisted).not.toContain('supersecret@');
    expect(persisted).toContain('[REDACTED]');

    const jsonSecret = JSON.stringify({
      apiKey: FAKE_OPENAI_KEY,
      Authorization: `Bearer ${FAKE_BEARER_TOKEN}`,
    });
    const redactedJson = redactSecrets(jsonSecret);
    expect(redactedJson).not.toContain(FAKE_OPENAI_KEY);
    expect(redactedJson).not.toContain(FAKE_BEARER_TOKEN);
    expect(JSON.parse(redactedJson)).toEqual({
      apiKey: '[REDACTED]',
      Authorization: '[REDACTED]',
    });

    const basicHeaderJson = JSON.stringify({
      Authorization: 'Basic dXNlcjpwYXNzMTIz',
    });
    const redactedBasic = redactSecrets(basicHeaderJson);
    expect(redactedBasic).not.toContain('dXNlcjpwYXNzMTIz');
    expect(JSON.parse(redactedBasic)).toEqual({
      Authorization: '[REDACTED]',
    });

    expect(redactSecrets('wss://bob:pass123@stream.vela.test/ws')).toBe(
      'wss://[REDACTED]@stream.vela.test/ws'
    );
    expect(redactSecrets('ws://carol:pw@localhost:8080')).toBe(
      'ws://[REDACTED]@localhost:8080'
    );

    const escapedJson = JSON.stringify({
      nested: JSON.stringify({
        apiKey: FAKE_OPENAI_KEY,
        Authorization: `Basic dXNlcjpwYXNzMTIz`,
      }),
    });
    const redactedEscaped = redactSecrets(escapedJson);
    expect(redactedEscaped).not.toContain(FAKE_OPENAI_KEY);
    expect(redactedEscaped).not.toContain('dXNlcjpwYXNzMTIz');
    expect(JSON.parse(JSON.parse(redactedEscaped).nested)).toEqual({
      apiKey: '[REDACTED]',
      Authorization: '[REDACTED]',
    });

    const benignHostPortEmail = '{"url":"https://api.example.com:8443","email":"alice@example.com"}';
    expect(redactSecrets(benignHostPortEmail)).toBe(benignHostPortEmail);
  });

  it('redacts generic token fields, cookie headers and bare JWTs', () => {
    const jsonTokens =
      '{"refresh_token":"generic-refresh-value-123456","token":"generic-token-value-123456"}';
    const redactedJson = redactSecrets(jsonTokens);
    expect(redactedJson).not.toContain('generic-refresh-value-123456');
    expect(redactedJson).not.toContain('generic-token-value-123456');

    const cookieHeader = 'Cookie: session=xyz789secret; csrftoken=abc123def';
    const redactedCookie = redactSecrets(cookieHeader);
    expect(redactedCookie).not.toContain('xyz789secret');
    expect(redactedCookie).not.toContain('abc123def');

    const jwt =
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    expect(redactSecrets(jwt)).toBe('[REDACTED_JWT]');

    expect(redactSecrets('Tap to first token: 255 ms')).toBe('Tap to first token: 255 ms');
  });
});
