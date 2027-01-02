/**
 * Module intent: canonical domain types for chat threads, messages, and
 * attachments. Owned by no runtime layer so both `store/` and `db/` may depend
 * on them without creating an upward dependency from the persistence layer.
 *
 * Previously these lived in `store/useChatStore.ts`, forcing `db/` to import
 * the store for types and producing a `db <-> store` import cycle.
 */

export interface ChatAttachment {
  id?: string;
  storage_path: string;
  mime_type: string;
  file_size: number;
  width?: number;
  height?: number;
  alt_text?: string;
  url?: string;
}

export interface FoldedSummary {
  omitted_bytes: number;
  tools: string[];
  tool_count: number;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at?: string;
  attachments?: ChatAttachment[];
  folded?: boolean;
  full_bytes?: number;
  folded_summary?: FoldedSummary;
  truncated?: boolean;
}

export interface Thread {
  id: string;
  title: string;
  updated_at: string;
  is_pinned?: boolean;
  agent?: string;
  active_skill?: string | null;
}
