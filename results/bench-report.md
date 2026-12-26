# Client Performance Benchmark

Generated: 2026-12-23T15:36:04.624Z | iterations per metric: 9

| Module | Metric | Unit | Median | p95 | Max |
| --- | --- | --- | ---: | ---: | ---: |
| chat-stream | turn-total-ms | ms | 2.00 | 3.00 | 3.00 |
| chat-stream | turn-ttft-ms | ms | 0.00 | 1.00 | 1.00 |
| chat-stream | turn-generation-ms | ms | 2.00 | 3.00 | 3.00 |
| chat-stream | turn-pipeline-chars-per-sec | chars/s | 800000.00 | 800000.00 | 800000.00 |
| startup | config-store-rehydrate | ms | 0.25 | 0.38 | 0.38 |
| startup | metrics-load | ms | 1.14 | 1.25 | 1.25 |
| startup | metrics-snapshot | ms | 0.17 | 0.34 | 0.34 |
| startup | metrics-to-json | ms | 3.73 | 5.02 | 5.02 |
| startup | turn-metrics-read | ms | 0.02 | 0.06 | 0.06 |
| storage | message_metrics.save | ms | 4.00 | 5.00 | 5.00 |
| storage | message_metrics.load_recent | ms | 5.00 | 8.00 | 8.00 |
| storage | message_metrics.load_thread | ms | 7.00 | 9.00 | 9.00 |
| storage | chat.history_load | ms | 4.00 | 9.00 | 9.00 |
| storage | message_metrics.prune | ms | 2.00 | 3.00 | 3.00 |
| ui-render | chip-mount-ms | ms | 1.13 | 1.70 | 1.70 |
| ui-render | hud-compact-mount-ms | ms | 5.01 | 13.22 | 13.22 |
| ui-render | hud-expanded-mount-ms | ms | 14.02 | 17.11 | 17.11 |
| ui-render | message-row-markdown-mount-ms | ms | 29.12 | 43.60 | 43.60 |

Advisory output only: baselines move through human-approved ratchet-forward, never automatically.
