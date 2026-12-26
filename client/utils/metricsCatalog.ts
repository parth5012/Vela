export type MetricCategory = 'ai' | 'ui' | 'network' | 'storage' | 'tasks' | 'media' | 'app';

export type CatalogMetricKind = 'counter' | 'timer' | 'histogram';

export type MetricUnit =
  | 'ms'
  | 'count'
  | 'bytes'
  | 'mib'
  | 'fps'
  | 'tok/s'
  | 'chars/s'
  | 'tokens'
  | 'steps';

export interface MetricDefinition {
  name: string;
  kind: CatalogMetricKind;
  unit: MetricUnit;
  label: string;
  description: string;
  target: number | null;
  warnAbove: number | null;
  warnBelow?: number | null;
  lowerIsBetter: boolean;
  category: MetricCategory;
}

export const HISTORY_MAX_QUERIES = 1;
export const HISTORY_MAX_DURATION_MS = 100;
export const THREAD_LIST_MAX_QUERIES = 2;
export const DEFAULT_EXPECTED_FRAME_MS = 1000 / 60;
export const DEFAULT_LONG_TASK_MS = 50;
export const DEFAULT_MAX_LONG_TASK_MS = 100;
export const DEFAULT_MAX_DROPPED_FRAMES = 0;
export const STARTUP_MAX_COLD_START_MS = 2500;
export const STARTUP_MAX_FIRST_FRAME_MS = 1000;
export const STARTUP_MAX_HYDRATE_DB_MS = 300;
export const STARTUP_MAX_HYDRATE_STORE_MS = 150;
export const SEND_MAX_TAP_TO_BUBBLE_MS = 50;
export const SEND_MAX_TAP_TO_FIRST_TOKEN_MS = 4000;
export const MIN_ACCEPTABLE_FPS = 45;
export const HEALTH_MAX_PROBE_RTT_MS = 5000;
export const HEALTH_COLD_START_THRESHOLD_MS = 5000;
export const SYNC_MAX_QUEUE_DEPTH = 50;
export const SYNC_MAX_QUEUE_AGE_MS = 300000;
export const SYNC_MAX_PUSH_DURATION_MS = 5000;
export const SYNC_MAX_PULL_DURATION_MS = 5000;

export const METRIC_NAMES = {
  SSE_ATTEMPTS: 'sse.attempts',
  SSE_SUCCESSES: 'sse.successes',
  SSE_TTFC: 'sse.ttfc',
  SSE_TURN_DURATION: 'sse.turn_duration',
  SSE_REQUEST_BYTES: 'sse.request_bytes',
  SSE_BYTES_RECEIVED: 'sse.bytes_received',
  SSE_CHUNK_COUNT: 'sse.chunk_count',
  SSE_IDLE_GAP_MAX: 'sse.idle_gap_max',
  SSE_FAILURES_HTTP_ERROR: 'sse.failures.http_error',
  SSE_FAILURES_TIMEOUT: 'sse.failures.timeout',
  SSE_FAILURES_EMPTY_RESPONSE: 'sse.failures.empty_response',
  SSE_FAILURES_ABORT: 'sse.failures.abort',
  SSE_FAILURES_NETWORK_ERROR: 'sse.failures.network_error',
  SSE_FAILURES_SERVER_ERROR: 'sse.failures.server_error',
  SSE_FAILURES_OTHER: 'sse.failures.other',
  CHAT_SEND_TAP_TO_BUBBLE_MS: 'chat.send.tap_to_bubble_ms',
  CHAT_SEND_TAP_TO_FIRST_TOKEN_MS: 'chat.send.tap_to_first_token_ms',
  CHAT_TURN_SETTLE_MS: 'chat.turn.settle_ms',
  CHAT_FIRST_CONTENT_MS: 'chat.first_content_ms',
  CHAT_CHARS_PER_SEC: 'chat.chars_per_sec',
  CHAT_RETRY_COUNT: 'chat.retry.count',
  CHAT_TURN_EMPTY_RESPONSE: 'chat.turn.empty_response',
  CHAT_METRICS_CORRUPT_COUNT: 'chat.metrics_corrupt_count',
  CLOUD_TTFT_MS: 'cloud.ttft_ms',
  CLOUD_TOTAL_MS: 'cloud.total_ms',
  CLOUD_STEPS: 'cloud.steps',
  CLOUD_TOKENS_IN: 'cloud.tokens_in',
  CLOUD_TOKENS_OUT: 'cloud.tokens_out',
  CLOUD_TOKENS_PER_SEC: 'cloud.tokens_per_sec',
  CLOUD_TOOL_COUNT: 'cloud.tool_count',
  CLOUD_TOOL_DURATION_MS: 'cloud.tool_duration_ms',
  CLOUD_ABORT_COUNT: 'cloud.abort_count',
  LOCAL_MODEL_LOAD_MS: 'local.model_load_ms',
  LOCAL_TTFT_MS: 'local.ttft_ms',
  LOCAL_TOTAL_MS: 'local.total_ms',
  LOCAL_ITERATIONS: 'local.iterations',
  LOCAL_TOKENS: 'local.tokens',
  LOCAL_TOKENS_PER_SEC: 'local.tokens_per_sec',
  LOCAL_CHARS_PER_SEC: 'local.chars_per_sec',
  LOCAL_FALLBACK_COUNT: 'local.fallback_count',
  LOCAL_TIMEOUT_COUNT: 'local.timeout_count',
  APP_COLD_START_MS: 'app.cold_start_ms',
  APP_FIRST_FRAME_MS: 'app.first_frame_ms',
  APP_READY_TO_INPUT_MS: 'app.ready_to_input_ms',
  APP_HYDRATE_DB_MS: 'app.hydrate.db_ms',
  APP_HYDRATE_STORE_MS: 'app.hydrate.store_ms',
  APP_SESSION_COUNT: 'app.session_count',
  FRAMES_DROPPED: 'frames.dropped',
  TASKS_LONG_COUNT: 'tasks.long.count',
  TASKS_LONG_MAX_MS: 'tasks.long.maxMs',
  UI_FPS: 'ui.fps',
  UI_MARKDOWN_PARSE_MS: 'ui.markdown_parse_ms',
  STORAGE_QUERY_COUNT: 'storage.query.count',
  STORAGE_QUERY_DURATION: 'storage.query.duration',
  STORAGE_WRITE_COUNT: 'storage.write.count',
  STORAGE_WRITE_DURATION: 'storage.write.duration',
  STORAGE_DB_SIZE_MIB: 'storage.db.size.mib',
  STORAGE_MIGRATION_DURATION_MS: 'storage.migration.duration_ms',
  STORAGE_PRUNE_COUNT: 'storage.prune.count',
  NET_HEALTH_COUNT: 'net.health.count',
  NET_HEALTH_DURATION: 'net.health.duration',
  NET_HEALTH_ERRORS: 'net.health.errors',
  NET_HEALTH_STATUS_2XX: 'net.health.status_2xx',
  NET_HEALTH_STATUS_3XX: 'net.health.status_3xx',
  NET_HEALTH_STATUS_4XX: 'net.health.status_4xx',
  NET_HEALTH_STATUS_5XX: 'net.health.status_5xx',
  NET_THREADS_COUNT: 'net.threads.count',
  NET_THREADS_DURATION: 'net.threads.duration',
  NET_THREADS_ERRORS: 'net.threads.errors',
  NET_THREADS_STATUS_2XX: 'net.threads.status_2xx',
  NET_THREADS_STATUS_3XX: 'net.threads.status_3xx',
  NET_THREADS_STATUS_4XX: 'net.threads.status_4xx',
  NET_THREADS_STATUS_5XX: 'net.threads.status_5xx',
  NET_MESSAGES_COUNT: 'net.messages.count',
  NET_MESSAGES_DURATION: 'net.messages.duration',
  NET_MESSAGES_ERRORS: 'net.messages.errors',
  NET_MESSAGES_STATUS_2XX: 'net.messages.status_2xx',
  NET_MESSAGES_STATUS_3XX: 'net.messages.status_3xx',
  NET_MESSAGES_STATUS_4XX: 'net.messages.status_4xx',
  NET_MESSAGES_STATUS_5XX: 'net.messages.status_5xx',
  NET_TASKS_COUNT: 'net.tasks.count',
  NET_TASKS_DURATION: 'net.tasks.duration',
  NET_TASKS_ERRORS: 'net.tasks.errors',
  NET_TASKS_STATUS_2XX: 'net.tasks.status_2xx',
  NET_TASKS_STATUS_3XX: 'net.tasks.status_3xx',
  NET_TASKS_STATUS_4XX: 'net.tasks.status_4xx',
  NET_TASKS_STATUS_5XX: 'net.tasks.status_5xx',
  NET_SYNC_COUNT: 'net.sync.count',
  NET_SYNC_DURATION: 'net.sync.duration',
  NET_SYNC_ERRORS: 'net.sync.errors',
  NET_SYNC_STATUS_2XX: 'net.sync.status_2xx',
  NET_SYNC_STATUS_3XX: 'net.sync.status_3xx',
  NET_SYNC_STATUS_4XX: 'net.sync.status_4xx',
  NET_SYNC_STATUS_5XX: 'net.sync.status_5xx',
  NET_OTHER_COUNT: 'net.other.count',
  NET_OTHER_DURATION: 'net.other.duration',
  NET_OTHER_ERRORS: 'net.other.errors',
  NET_OTHER_STATUS_2XX: 'net.other.status_2xx',
  NET_OTHER_STATUS_3XX: 'net.other.status_3xx',
  NET_OTHER_STATUS_4XX: 'net.other.status_4xx',
  NET_OTHER_STATUS_5XX: 'net.other.status_5xx',
  NET_DAILY_SUMMARY: 'net.daily_summary',
  HEALTH_PROBE_RTT_MS: 'health.probe.rtt_ms',
  HEALTH_PROBE_COUNT: 'health.probe.count',
  HEALTH_PROBE_COLD_START_COUNT: 'health.probe.cold_start_count',
  HEALTH_PROBE_FAILURES_TIMEOUT: 'health.probe.failures.timeout',
  HEALTH_PROBE_FAILURES_HTTP_ERROR: 'health.probe.failures.http_error',
  HEALTH_PROBE_FAILURES_NETWORK_ERROR: 'health.probe.failures.network_error',
  HEALTH_PROBE_FAILURES_ABORT: 'health.probe.failures.abort',
  SYNC_QUEUE_DEPTH: 'sync.queue_depth',
  SYNC_QUEUE_OLDEST_AGE_MS: 'sync.queue_oldest_age_ms',
  SYNC_PUSH_DURATION_MS: 'sync.push_duration_ms',
  SYNC_PULL_DURATION_MS: 'sync.pull_duration_ms',
  TASK_RUN_DURATION_MS: 'task.run_duration_ms',
  TASK_RUN_COUNT: 'task.run_count',
  VOICE_TRANSCRIBE_MS: 'voice.transcribe_ms',
  ATTACH_COMPRESS_MS: 'attach.compress_ms',
  ATTACH_UPLOAD_MS: 'attach.upload_ms',
  IMG_GENERATE_MS: 'img.generate_ms',
  BROWSER_PAGE_LOAD_MS: 'browser.page_load_ms',
} as const;

export type MetricKey = (typeof METRIC_NAMES)[keyof typeof METRIC_NAMES];

function def(
  name: string,
  kind: CatalogMetricKind,
  unit: MetricUnit,
  label: string,
  description: string,
  target: number | null,
  warnAbove: number | null,
  lowerIsBetter: boolean,
  category: MetricCategory,
  warnBelow: number | null = null
): MetricDefinition {
  return {
    name,
    kind,
    unit,
    label,
    description,
    target,
    warnAbove,
    warnBelow,
    lowerIsBetter,
    category,
  };
}

function buildNetworkDefinitions(): Record<string, MetricDefinition> {
  const endpoints = ['health', 'threads', 'messages', 'tasks', 'sync', 'other'] as const;
  const entries: Record<string, MetricDefinition> = {
    'net.daily_summary': def(
      'net.daily_summary',
      'counter',
      'count',
      'Network daily summary',
      'Cumulative network requests recorded at daily summary flush.',
      null,
      null,
      true,
      'network'
    ),
  };
  for (const ep of endpoints) {
    entries[`net.${ep}.count`] = def(
      `net.${ep}.count`,
      'counter',
      'count',
      `Requests (${ep})`,
      `Total HTTP requests sent to ${ep} endpoints.`,
      null,
      null,
      true,
      'network'
    );
    entries[`net.${ep}.duration`] = def(
      `net.${ep}.duration`,
      'histogram',
      'ms',
      `Latency (${ep})`,
      `Round-trip duration for ${ep} HTTP requests.`,
      500,
      2000,
      true,
      'network'
    );
    entries[`net.${ep}.errors`] = def(
      `net.${ep}.errors`,
      'counter',
      'count',
      `Errors (${ep})`,
      `Failed or non-2xx HTTP requests for ${ep} endpoints.`,
      0,
      1,
      true,
      'network'
    );
    for (const code of ['2xx', '3xx', '4xx', '5xx'] as const) {
      const name = `net.${ep}.status_${code}`;
      entries[name] = def(
        name,
        'counter',
        'count',
        `HTTP ${code} (${ep})`,
        `Count of HTTP ${code} responses for ${ep} endpoints.`,
        code === '5xx' || code === '4xx' ? 0 : null,
        code === '5xx' || code === '4xx' ? 1 : null,
        true,
        'network'
      );
    }
  }
  return entries;
}

const CORE_DEFINITIONS: Record<string, MetricDefinition> = {
  'sse.attempts': def('sse.attempts', 'counter', 'count', 'SSE attempts', 'Total SSE stream attempts.', null, null, true, 'network'),
  'sse.successes': def('sse.successes', 'counter', 'count', 'SSE successes', 'Completed SSE stream attempts.', null, null, true, 'network'),
  'sse.ttfc': def('sse.ttfc', 'timer', 'ms', 'SSE first chunk', 'Time to first transport chunk over SSE.', 1000, 3000, true, 'network'),
  'sse.turn_duration': def('sse.turn_duration', 'timer', 'ms', 'SSE turn duration', 'End-to-end SSE turn duration including retries.', 5000, 15000, true, 'network'),
  'sse.request_bytes': def('sse.request_bytes', 'histogram', 'bytes', 'SSE request size', 'UTF-8 byte length of SSE request payload.', null, null, true, 'network'),
  'sse.bytes_received': def('sse.bytes_received', 'histogram', 'bytes', 'SSE bytes received', 'Total transport bytes received over SSE.', null, null, true, 'network'),
  'sse.chunk_count': def('sse.chunk_count', 'histogram', 'count', 'SSE chunk count', 'Number of SSE events parsed in one stream.', null, null, true, 'network'),
  'sse.idle_gap_max': def('sse.idle_gap_max', 'histogram', 'ms', 'SSE max idle gap', 'Longest gap between consecutive SSE reads.', 1000, 5000, true, 'network'),
  'sse.failures.http_error': def('sse.failures.http_error', 'counter', 'count', 'SSE HTTP errors', 'SSE failures caused by non-2xx HTTP status.', 0, 1, true, 'network'),
  'sse.failures.timeout': def('sse.failures.timeout', 'counter', 'count', 'SSE timeouts', 'SSE failures caused by request or idle timeout.', 0, 1, true, 'network'),
  'sse.failures.empty_response': def('sse.failures.empty_response', 'counter', 'count', 'SSE empty responses', 'SSE streams that ended with no content.', 0, 1, true, 'network'),
  'sse.failures.abort': def('sse.failures.abort', 'counter', 'count', 'SSE aborts', 'SSE streams cancelled by user or caller signal.', null, null, true, 'network'),
  'sse.failures.network_error': def('sse.failures.network_error', 'counter', 'count', 'SSE network errors', 'SSE failures caused by transport/network errors.', 0, 1, true, 'network'),
  'sse.failures.server_error': def('sse.failures.server_error', 'counter', 'count', 'SSE server errors', 'SSE failures emitted as server error events.', 0, 1, true, 'network'),
  'sse.failures.other': def('sse.failures.other', 'counter', 'count', 'SSE other errors', 'Uncategorized SSE stream failures.', 0, 1, true, 'network'),

  'chat.send.tap_to_bubble_ms': def('chat.send.tap_to_bubble_ms', 'timer', 'ms', 'Tap to bubble', 'Delay from tapping Send to optimistic user bubble render.', 16, SEND_MAX_TAP_TO_BUBBLE_MS, true, 'ai'),
  'chat.send.tap_to_first_token_ms': def('chat.send.tap_to_first_token_ms', 'timer', 'ms', 'Tap to first token', 'Delay from tapping Send to first visible assistant token.', 1500, SEND_MAX_TAP_TO_FIRST_TOKEN_MS, true, 'ai'),
  'chat.turn.settle_ms': def('chat.turn.settle_ms', 'timer', 'ms', 'Turn settle time', 'Delay from tapping Send until assistant message settles.', 5000, 15000, true, 'ai'),
  'chat.first_content_ms': def('chat.first_content_ms', 'timer', 'ms', 'First content', 'Engine request start to first visible content token.', 1200, 3500, true, 'ai'),
  'chat.chars_per_sec': def('chat.chars_per_sec', 'histogram', 'chars/s', 'Chat output speed', 'Visible output character throughput per second.', 60, null, false, 'ai', 20),
  'chat.retry.count': def('chat.retry.count', 'counter', 'count', 'Chat retries', 'Automatic retries across chat turns.', 0, 2, true, 'ai'),
  'chat.turn.empty_response': def('chat.turn.empty_response', 'counter', 'count', 'Empty turns', 'Turns that completed with zero visible output.', 0, 1, true, 'ai'),
  'chat.metrics_corrupt_count': def('chat.metrics_corrupt_count', 'counter', 'count', 'Corrupt turn metrics', 'Turn metrics rows that failed schema validation.', 0, 1, true, 'ai'),

  'cloud.ttft_ms': def('cloud.ttft_ms', 'timer', 'ms', 'Cloud TTFT', 'Time to first token for direct cloud providers.', 1500, 4000, true, 'ai'),
  'cloud.total_ms': def('cloud.total_ms', 'timer', 'ms', 'Cloud turn duration', 'Total duration of direct cloud generation.', 6000, 20000, true, 'ai'),
  'cloud.steps': def('cloud.steps', 'histogram', 'steps', 'Cloud steps', 'Tool-loop steps executed during a cloud turn.', 3, 8, true, 'ai'),
  'cloud.tokens_in': def('cloud.tokens_in', 'histogram', 'tokens', 'Cloud prompt tokens', 'Input prompt tokens consumed by cloud provider.', null, null, true, 'ai'),
  'cloud.tokens_out': def('cloud.tokens_out', 'histogram', 'tokens', 'Cloud output tokens', 'Completion tokens generated by cloud provider.', null, null, true, 'ai'),
  'cloud.tokens_per_sec': def('cloud.tokens_per_sec', 'histogram', 'tok/s', 'Cloud token rate', 'Cloud output tokens generated per second.', 30, null, false, 'ai', 10),
  'cloud.tool_count': def('cloud.tool_count', 'histogram', 'count', 'Cloud tool calls', 'Tools invoked during a cloud turn.', null, null, true, 'ai'),
  'cloud.tool_duration_ms': def('cloud.tool_duration_ms', 'histogram', 'ms', 'Cloud tool duration', 'Time spent executing client-side cloud tools.', 500, 2000, true, 'ai'),
  'cloud.abort_count': def('cloud.abort_count', 'counter', 'count', 'Cloud aborts', 'Aborted direct cloud requests.', null, null, true, 'ai'),

  'local.model_load_ms': def('local.model_load_ms', 'timer', 'ms', 'Model load time', 'Duration to load on-device inference model into memory.', 1500, 5000, true, 'ai'),
  'local.ttft_ms': def('local.ttft_ms', 'timer', 'ms', 'Local TTFT', 'Time to first token for on-device inference.', 1000, 3000, true, 'ai'),
  'local.total_ms': def('local.total_ms', 'timer', 'ms', 'Local turn duration', 'Total on-device generation duration.', 8000, 25000, true, 'ai'),
  'local.iterations': def('local.iterations', 'histogram', 'steps', 'Local loop steps', 'Agent loop iterations during local execution.', 3, 6, true, 'ai'),
  'local.tokens': def('local.tokens', 'histogram', 'tokens', 'Local output tokens', 'Tokens generated by on-device model.', null, null, true, 'ai'),
  'local.tokens_per_sec': def('local.tokens_per_sec', 'histogram', 'tok/s', 'Local token rate', 'On-device tokens generated per second.', 15, null, false, 'ai', 5),
  'local.chars_per_sec': def('local.chars_per_sec', 'histogram', 'chars/s', 'Local char rate', 'On-device characters generated per second.', 45, null, false, 'ai', 15),
  'local.fallback_count': def('local.fallback_count', 'counter', 'count', 'Local fallback count', 'Turns served by mock/fallback local path.', 0, 1, true, 'ai'),
  'local.timeout_count': def('local.timeout_count', 'counter', 'count', 'Local timeouts', 'On-device generations aborted by timeout.', 0, 1, true, 'ai'),

  'app.cold_start_ms': def('app.cold_start_ms', 'timer', 'ms', 'Cold start', 'Process launch to initial interactive screen.', 1200, STARTUP_MAX_COLD_START_MS, true, 'app'),
  'app.first_frame_ms': def('app.first_frame_ms', 'timer', 'ms', 'First frame', 'Launch to first rendered frame.', 400, STARTUP_MAX_FIRST_FRAME_MS, true, 'app'),
  'app.ready_to_input_ms': def('app.ready_to_input_ms', 'timer', 'ms', 'Ready to input', 'Launch until chat composer accepts user input.', 1200, STARTUP_MAX_COLD_START_MS, true, 'app'),
  'app.hydrate.db_ms': def('app.hydrate.db_ms', 'timer', 'ms', 'DB hydration', 'Duration of initial SQLite thread/message hydration.', 100, STARTUP_MAX_HYDRATE_DB_MS, true, 'app'),
  'app.hydrate.store_ms': def('app.hydrate.store_ms', 'timer', 'ms', 'Store hydration', 'Duration of Zustand store hydration on startup.', 50, STARTUP_MAX_HYDRATE_STORE_MS, true, 'app'),
  'app.session_count': def('app.session_count', 'counter', 'count', 'App sessions', 'Number of recorded app launch sessions.', null, null, true, 'app'),

  'frames.dropped': def('frames.dropped', 'counter', 'count', 'Dropped frames', 'Missed JS frames inferred from rAF cadence gaps.', DEFAULT_MAX_DROPPED_FRAMES, 2, true, 'ui'),
  'tasks.long.count': def('tasks.long.count', 'counter', 'count', 'Long tasks', 'JS thread stalls exceeding 50ms.', 0, 1, true, 'ui'),
  'tasks.long.maxMs': def('tasks.long.maxMs', 'histogram', 'ms', 'Max long task', 'Longest JS thread stall between frames.', DEFAULT_LONG_TASK_MS, DEFAULT_MAX_LONG_TASK_MS, true, 'ui'),
  'ui.fps': def('ui.fps', 'histogram', 'fps', 'UI frame rate', 'Measured JS frame rate over 1s windows.', 55, null, false, 'ui', MIN_ACCEPTABLE_FPS),
  'ui.markdown_parse_ms': def('ui.markdown_parse_ms', 'histogram', 'ms', 'Markdown parse', 'Duration of incremental markdown block parsing.', 8, 16, true, 'ui'),

  'storage.query.count': def('storage.query.count', 'counter', 'count', 'SQLite queries', 'Total instrumented SQLite read queries.', HISTORY_MAX_QUERIES, THREAD_LIST_MAX_QUERIES, true, 'storage'),
  'storage.query.duration': def('storage.query.duration', 'histogram', 'ms', 'SQLite query time', 'Duration of instrumented SQLite read queries.', 25, HISTORY_MAX_DURATION_MS, true, 'storage'),
  'storage.write.count': def('storage.write.count', 'counter', 'count', 'SQLite writes', 'Total instrumented SQLite write operations.', 1, 5, true, 'storage'),
  'storage.write.duration': def('storage.write.duration', 'histogram', 'ms', 'SQLite write time', 'Duration of instrumented SQLite write operations.', 25, 100, true, 'storage'),
  'storage.db.size.mib': def('storage.db.size.mib', 'histogram', 'mib', 'Database size', 'Size of on-device SQLite database file in MiB.', 50, 200, true, 'storage'),
  'storage.migration.duration_ms': def('storage.migration.duration_ms', 'timer', 'ms', 'DB migration time', 'Duration of SQLite schema migration pass.', 100, 500, true, 'storage'),
  'storage.prune.count': def('storage.prune.count', 'counter', 'count', 'DB rows pruned', 'Rows deleted during local database pruning.', null, null, true, 'storage'),

  'health.probe.rtt_ms': def('health.probe.rtt_ms', 'histogram', 'ms', 'Health probe RTT', 'Round-trip duration of /health connectivity probes.', 500, 2000, true, 'network'),
  'health.probe.count': def('health.probe.count', 'counter', 'count', 'Health probes', 'Total /health connectivity probes executed.', null, null, true, 'network'),
  'health.probe.cold_start_count': def('health.probe.cold_start_count', 'counter', 'count', 'Cold-start probes', 'Health probes exceeding 5000ms (cold backend wake).', 0, 1, true, 'network'),
  'health.probe.failures.timeout': def('health.probe.failures.timeout', 'counter', 'count', 'Health probe timeouts', 'Health probes aborted by timeout.', 0, 1, true, 'network'),
  'health.probe.failures.http_error': def('health.probe.failures.http_error', 'counter', 'count', 'Health probe HTTP errors', 'Health probes returning non-2xx HTTP status.', 0, 1, true, 'network'),
  'health.probe.failures.network_error': def('health.probe.failures.network_error', 'counter', 'count', 'Health probe network errors', 'Health probes failing due to network error.', 0, 1, true, 'network'),
  'health.probe.failures.abort': def('health.probe.failures.abort', 'counter', 'count', 'Health probe aborts', 'Health probes cancelled by caller signal.', null, null, true, 'network'),

  'sync.queue_depth': def('sync.queue_depth', 'histogram', 'count', 'Sync queue depth', 'Pending offline operations waiting to sync.', 0, 10, true, 'storage'),
  'sync.queue_oldest_age_ms': def('sync.queue_oldest_age_ms', 'histogram', 'ms', 'Oldest queued item', 'Age of oldest unsynced local operation.', 60000, SYNC_MAX_QUEUE_AGE_MS, true, 'storage'),
  'sync.push_duration_ms': def('sync.push_duration_ms', 'timer', 'ms', 'Sync push time', 'Duration to push pending local changes to backend.', 1000, SYNC_MAX_PUSH_DURATION_MS, true, 'network'),
  'sync.pull_duration_ms': def('sync.pull_duration_ms', 'timer', 'ms', 'Sync pull time', 'Duration to pull remote changes from backend.', 1000, SYNC_MAX_PULL_DURATION_MS, true, 'network'),

  'task.run_duration_ms': def('task.run_duration_ms', 'timer', 'ms', 'Task run duration', 'Execution time of scheduled or manual background task.', 5000, 20000, true, 'tasks'),
  'task.run_count': def('task.run_count', 'counter', 'count', 'Task runs', 'Total scheduled or manual background task executions.', null, null, true, 'tasks'),

  'voice.transcribe_ms': def('voice.transcribe_ms', 'timer', 'ms', 'Voice transcribe time', 'Duration to transcribe recorded audio to text.', 1500, 5000, true, 'media'),
  'attach.compress_ms': def('attach.compress_ms', 'timer', 'ms', 'Attachment compress time', 'Duration to resize/compress image attachment.', 500, 2000, true, 'media'),
  'attach.upload_ms': def('attach.upload_ms', 'timer', 'ms', 'Attachment upload time', 'Duration to upload attachment to backend.', 2000, 8000, true, 'media'),
  'img.generate_ms': def('img.generate_ms', 'timer', 'ms', 'Image generate time', 'Duration to generate an image locally or via API.', 10000, 30000, true, 'media'),
  'browser.page_load_ms': def('browser.page_load_ms', 'timer', 'ms', 'Browser page load', 'WebView page load duration.', 2500, 8000, true, 'media'),
};

const ALL_DEFINITIONS: Record<string, MetricDefinition> = {
  ...CORE_DEFINITIONS,
  ...buildNetworkDefinitions(),
};

export const METRIC_DEFINITIONS: Record<MetricKey, MetricDefinition> = ALL_DEFINITIONS;

export const ALL_METRIC_NAMES: readonly MetricKey[] = Object.keys(METRIC_DEFINITIONS) as MetricKey[];

export function getMetricDefinition(name: string): MetricDefinition | undefined {
  if (Object.prototype.hasOwnProperty.call(ALL_DEFINITIONS, name)) {
    return ALL_DEFINITIONS[name];
  }
  if (name.startsWith('net.') && name.endsWith('.duration')) {
    return METRIC_DEFINITIONS['net.other.duration'];
  }
  if (name.startsWith('net.') && name.endsWith('.errors')) {
    return METRIC_DEFINITIONS['net.other.errors'];
  }
  if (name.startsWith('net.') && name.endsWith('.count')) {
    return METRIC_DEFINITIONS['net.other.count'];
  }
  if (name.startsWith('health.probe.failures.')) {
    return METRIC_DEFINITIONS['health.probe.failures.network_error'];
  }
  if (name.startsWith('sse.failures.')) {
    return METRIC_DEFINITIONS['sse.failures.other'];
  }
  return undefined;
}

const GENERIC_SECRET_KV =
  /((?:api[_-]?key|secret|password|passwd|auth[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|token|cookie|credential|private[_-]?key|jwt)(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?)([^\s"',}\\]+)/gi;

function redactGenericSecrets(input: string): string {
  return input.replace(GENERIC_SECRET_KV, (match, prefix: string, value: string) => {
    if (value.length < 8) return match;
    return `${prefix}[REDACTED]`;
  });
}

export function redactSecrets(input: string): string {
  const cookieHeader = input.replace(/((?:set-)?cookie\s*[:=]\s*)([^\r\n]+)/gi, '$1[REDACTED]');
  const jwt = cookieHeader.replace(
    /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g,
    '[REDACTED_JWT]'
  );
  return redactGenericSecrets(
    jwt
      .replace(/(Authorization(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?)([^\r\n,;}"'\\]+)/gi, '$1[REDACTED]')
      .replace(/(Bearer\s+)[^\s"',;}\\]+/gi, '$1[REDACTED]')
      .replace(/\b(?:sk-[A-Za-z0-9_-]{6,}|AIza[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9_-]{6,}|xai-[A-Za-z0-9_-]{6,}|hf_[A-Za-z0-9_-]{6,}|ghp_[A-Za-z0-9_-]{6,}|pk_[A-Za-z0-9_-]{6,}|vela_[A-Za-z0-9_-]{6,})\b/g, '[REDACTED]')
      .replace(/([?&](?:api_?key|token|secret|password|auth|key)=)([^&\s"']+)/gi, '$1[REDACTED]')
      .replace(/((?:https?|wss?):\/\/)([^:@\s/"'<>]+):([^@\s/"'<>]+)@/gi, '$1[REDACTED]@')
      .replace(/((?:api[_-]?key|secret|password|auth[_-]?token|access[_-]?token)(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?)([^\s"',}\\]+)/gi, '$1[REDACTED]')
  );
}
