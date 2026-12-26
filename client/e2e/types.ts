import type { ChatTurnMetrics } from '../utils/chatTurnMetrics';
import type { MetricsSnapshot } from '../utils/metrics';

export interface E2EMetricsState {
  snapshot: MetricsSnapshot;
  recentTurns: ChatTurnMetrics[];
}
