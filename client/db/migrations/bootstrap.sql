-- Latest-schema bootstrap for EMPTY databases only; see tryBootstrapEmptyDatabase in client/db/client.ts.
-- Squashed equivalent of every journal migration in meta/_journal.json (currently 0000..0011): final
-- tables in final column order, the messages FTS5 virtual table with its triggers, and the one index.
-- memories is deliberately absent: it is created lazily by db/memoryRepository, not by a migration.
-- When a migration is added, regenerate this file from the fully migrated schema; the schema
-- equivalence test in client/__tests__/db.test.ts fails until bootstrap and migrations agree.
CREATE TABLE `threads` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`agent` text DEFAULT 'personal assistant' NOT NULL,
	`updated_at` text NOT NULL,
	`is_pinned` integer DEFAULT false NOT NULL,
	`active_skill` text
);
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`role` text NOT NULL,
	`content` text NOT NULL,
	`provider` text NOT NULL,
	`created_at` integer NOT NULL,
	`pending` integer DEFAULT false NOT NULL,
	`server_id` text,
	FOREIGN KEY (`conversation_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `operation_log` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`conversation_id` text NOT NULL,
	`payload` text NOT NULL,
	`created_at` integer NOT NULL
);
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`status` text DEFAULT 'active' NOT NULL,
	`recurrence_rule` text NOT NULL,
	`linked_agent` text,
	`task_prompt` text NOT NULL,
	`last_run` integer,
	`next_run` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`connection_mode` text
);
CREATE TABLE `task_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`status` text NOT NULL,
	`started_at` integer NOT NULL,
	`completed_at` integer,
	`output` text,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE VIRTUAL TABLE `messages_fts` USING fts5(
	content,
	content='messages',
	content_rowid='rowid',
	tokenize = 'porter unicode61'
);
CREATE TRIGGER `messages_fts_ai` AFTER INSERT ON `messages` BEGIN
	INSERT INTO `messages_fts`(rowid, content) VALUES (new.rowid, new.content);
END;
CREATE TRIGGER `messages_fts_ad` AFTER DELETE ON `messages` BEGIN
	INSERT INTO `messages_fts`(`messages_fts`, rowid, content) VALUES ('delete', old.rowid, old.content);
END;
CREATE TRIGGER `messages_fts_au` AFTER UPDATE OF `content` ON `messages` BEGIN
	INSERT INTO `messages_fts`(`messages_fts`, rowid, content) VALUES ('delete', old.rowid, old.content);
	INSERT INTO `messages_fts`(rowid, content) VALUES (new.rowid, new.content);
END;
CREATE TABLE `task_executions` (
  `id` text PRIMARY KEY NOT NULL,
  `task_id` text NOT NULL REFERENCES `tasks` (`id`) ON DELETE CASCADE,
  `backend_run_id` text,
  `status` text NOT NULL DEFAULT 'pending',
  `current_step_index` integer NOT NULL DEFAULT 0,
  `started_at` integer NOT NULL,
  `completed_at` integer,
  `cancelled` integer DEFAULT 0 NOT NULL,
  `interrupted` integer DEFAULT 0 NOT NULL,
  `awaiting_approval` integer DEFAULT 0 NOT NULL,
  `task_plan` text,
  `last_action` text
);
CREATE TABLE `task_step_executions` (
  `id` text PRIMARY KEY NOT NULL,
  `execution_id` text NOT NULL REFERENCES `task_executions` (`id`) ON DELETE CASCADE,
  `step_index` integer NOT NULL,
  `status` text NOT NULL DEFAULT 'pending',
  `started_at` integer NOT NULL,
  `completed_at` integer,
  `output` text
);
CREATE TABLE `check_ins` (
	`id` text PRIMARY KEY NOT NULL,
	`date` text NOT NULL,
	`mood` integer NOT NULL,
	`energy` integer NOT NULL,
	`win` text,
	`carrying` text,
	`note` text,
	`synced` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL
);
CREATE TABLE `message_vectors` (
	`message_id` text PRIMARY KEY NOT NULL,
	`embedding` text NOT NULL,
	`model` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`icon` text,
	`system_prompt` text NOT NULL,
	`compact_prompt_instructions` text,
	`model` text,
	`is_preset` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
CREATE TABLE `executed_tool_marks` (
	`message_key` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL
);
CREATE TABLE `installed_plugins` (
	`plugin_id` text PRIMARY KEY NOT NULL,
	`version` text NOT NULL,
	`manifest_json` text NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`installed_at` text NOT NULL,
	`updated_at` text NOT NULL
);
CREATE TABLE message_metrics (
  message_id text PRIMARY KEY NOT NULL,
  conversation_id text NOT NULL,
  turn_id text,
  engine text NOT NULL,
  created_at integer NOT NULL,
  data text NOT NULL,
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);
CREATE INDEX idx_message_metrics_conv_created ON message_metrics(conversation_id, created_at DESC);
