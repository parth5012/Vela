CREATE TABLE IF NOT EXISTS message_metrics (
  message_id text PRIMARY KEY NOT NULL,
  conversation_id text NOT NULL,
  turn_id text,
  engine text NOT NULL,
  created_at integer NOT NULL,
  data text NOT NULL,
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_message_metrics_conv_created ON message_metrics(conversation_id, created_at DESC);