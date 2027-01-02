import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
import type { ConnectionMode } from '../types/connection';

export const threads = sqliteTable('threads', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  agent: text('agent').default('personal assistant').notNull(),
  updated_at: text('updated_at').notNull(),
  is_pinned: integer('is_pinned', { mode: 'boolean' }).default(false).notNull(),
  active_skill: text('active_skill'),
});

export const agents = sqliteTable('agents', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  icon: text('icon'),
  system_prompt: text('system_prompt').notNull(),
  compact_prompt_instructions: text('compact_prompt_instructions'),
  model: text('model'),
  is_preset: integer('is_preset', { mode: 'boolean' }).default(false).notNull(),
  created_at: text('created_at').notNull(),
  updated_at: text('updated_at').notNull(),
});

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  conversation_id: text('conversation_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  role: text('role').$type<'user' | 'assistant'>().notNull(),
  content: text('content').notNull(),
  provider: text('provider').notNull(),
  created_at: integer('created_at').notNull(),
  pending: integer('pending', { mode: 'boolean' }).default(false).notNull(),
  server_id: text('server_id'),
  projection_meta: text('projection_meta'),
});

export const operationLog = sqliteTable('operation_log', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  conversation_id: text('conversation_id').notNull(),
  payload: text('payload').notNull(),
  created_at: integer('created_at').notNull(),
});

export type ThreadEntity = typeof threads.$inferSelect;
export type InsertThreadEntity = typeof threads.$inferInsert;
export type AgentEntity = typeof agents.$inferSelect;
export type InsertAgentEntity = typeof agents.$inferInsert;
export type MessageEntity = typeof messages.$inferSelect;
export type InsertMessageEntity = typeof messages.$inferInsert;
export type OperationLogEntity = typeof operationLog.$inferSelect;
export type InsertOperationLogEntity = typeof operationLog.$inferInsert;

// #299: side table for per-message needle_embed vectors. Kept out of
// `messages` so the FTS5 content table and its triggers stay untouched.
// `model` records provenance — the shipped needle3.cact vectors come from the
// confidence head's probe pool and are NOT contrastively trained (#290).
export const messageVectors = sqliteTable('message_vectors', {
  message_id: text('message_id')
    .primaryKey()
    .references(() => messages.id, { onDelete: 'cascade' }),
  embedding: text('embedding').notNull(),
  model: text('model').notNull(),
  created_at: integer('created_at').notNull(),
});

export type MessageVectorEntity = typeof messageVectors.$inferSelect;
export type InsertMessageVectorEntity = typeof messageVectors.$inferInsert;

export const tasks = sqliteTable('tasks', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description'),
  status: text('status').$type<'active' | 'paused'>().default('active').notNull(),
  recurrence_rule: text('recurrence_rule').notNull(),
  linked_agent: text('linked_agent'),
  task_prompt: text('task_prompt').notNull(),
  connection_mode: text('connection_mode').$type<ConnectionMode>(),
  last_run: integer('last_run'),
  next_run: integer('next_run'),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
});

export const taskRuns = sqliteTable('task_runs', {
  id: text('id').primaryKey(),
  task_id: text('task_id')
    .notNull()
    .references(() => tasks.id, { onDelete: 'cascade' }),
  status: text('status').$type<'running' | 'completed' | 'failed'>().notNull(),
  started_at: integer('started_at').notNull(),
  completed_at: integer('completed_at'),
  output: text('output'),
});

export type TaskEntity = typeof tasks.$inferSelect;
export type InsertTaskEntity = typeof tasks.$inferInsert;
export type TaskRunEntity = typeof taskRuns.$inferSelect;
export type InsertTaskRunEntity = typeof taskRuns.$inferInsert;

export const taskExecutions = sqliteTable('task_executions', {
  id: text('id').primaryKey(),
  task_id: text('task_id')
    .notNull()
    .references(() => tasks.id, { onDelete: 'cascade' }),
  backend_run_id: text('backend_run_id'),
  status: text('status')
    .$type<'pending' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'>()
    .default('pending')
    .notNull(),
  current_step_index: integer('current_step_index').notNull().default(0),
  started_at: integer('started_at').notNull(),
  completed_at: integer('completed_at'),
  cancelled: integer('cancelled', { mode: 'boolean' }).notNull().default(false),
  interrupted: integer('interrupted', { mode: 'boolean' }).notNull().default(false),
  awaiting_approval: integer('awaiting_approval', { mode: 'boolean' }).notNull().default(false),
  task_plan: text('task_plan'),
  last_action: text('last_action'),
});

export const taskStepExecutions = sqliteTable('task_step_executions', {
  id: text('id').primaryKey(),
  execution_id: text('execution_id')
    .notNull()
    .references(() => taskExecutions.id, { onDelete: 'cascade' }),
  step_index: integer('step_index').notNull(),
  status: text('status')
    .$type<'pending' | 'running' | 'completed' | 'failed'>()
    .default('pending')
    .notNull(),
  started_at: integer('started_at').notNull(),
  completed_at: integer('completed_at'),
  output: text('output'),
});

export type TaskExecutionEntity = typeof taskExecutions.$inferSelect;
export type InsertTaskExecutionEntity = typeof taskExecutions.$inferInsert;
export type TaskStepExecutionEntity = typeof taskStepExecutions.$inferSelect;
export type InsertTaskStepExecutionEntity = typeof taskStepExecutions.$inferInsert;

export const checkIns = sqliteTable('check_ins', {
  id: text('id').primaryKey(),
  date: text('date').notNull(),
  mood: integer('mood').notNull(),
  energy: integer('energy').notNull(),
  win: text('win'),
  carrying: text('carrying'),
  note: text('note'),
  synced: integer('synced', { mode: 'boolean' }).default(false).notNull(),
  created_at: integer('created_at').notNull(),
});

export type CheckInEntity = typeof checkIns.$inferSelect;
export type InsertCheckInEntity = typeof checkIns.$inferInsert;

export const memories = sqliteTable('memories', {
  id: text('id').primaryKey(),
  conversation_id: text('conversation_id').notNull(),
  fact: text('fact').notNull(),
  created_at: integer('created_at').notNull(),
});

export type MemoryEntity = typeof memories.$inferSelect;
export type InsertMemoryEntity = typeof memories.$inferInsert;

export const executedToolMarks = sqliteTable('executed_tool_marks', {
  message_key: text('message_key').primaryKey(),
  created_at: integer('created_at').notNull(),
});

export type ExecutedToolMarkEntity = typeof executedToolMarks.$inferSelect;
export type InsertExecutedToolMarkEntity = typeof executedToolMarks.$inferInsert;

export const messageMetrics = sqliteTable('message_metrics', {
  message_id: text('message_id')
    .primaryKey()
    .references(() => messages.id, { onDelete: 'cascade' }),
  conversation_id: text('conversation_id').notNull(),
  turn_id: text('turn_id'),
  engine: text('engine').notNull(),
  created_at: integer('created_at').notNull(),
  data: text('data').notNull(),
});

export type MessageMetricEntity = typeof messageMetrics.$inferSelect;
export type NewMessageMetricEntity = typeof messageMetrics.$inferInsert;

export const installedPlugins = sqliteTable('installed_plugins', {
  plugin_id: text('plugin_id').primaryKey(),
  version: text('version').notNull(),
  manifest_json: text('manifest_json').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).default(true).notNull(),
  installed_at: text('installed_at').notNull(),
  updated_at: text('updated_at').notNull(),
});

export type InstalledPluginEntity = typeof installedPlugins.$inferSelect;
export type InsertInstalledPluginEntity = typeof installedPlugins.$inferInsert;

