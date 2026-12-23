import { formatDateDividerLabel, parseSafeDate, toLocalDateKey } from './date';
import type { Message } from '../types/chat';

/**
 * Discriminated union feed items for the inverted chat FlatList.
 *
 * Governed by ADR-0005 and docs/wayfinder/281-date-divider-spec.md.
 * Items are built chronologically (divider prepended per day cluster),
 * then reversed so index 0 is the newest row for `<FlatList inverted />`.
 */
export type ChatFeedItem =
  | {
      type: 'message';
      id: string;
      message: Message;
    }
  | {
      type: 'date_divider';
      id: string;
      dateKey: string;
      label: string;
    };

interface CachedFeedMessage {
  item: Extract<ChatFeedItem, { type: 'message' }>;
  dateKey: string | null;
  date: Date | null;
}

const messageFeedCache = new WeakMap<Message, CachedFeedMessage>();

function toCachedFeedMessage(message: Message): CachedFeedMessage {
  const cached = messageFeedCache.get(message);
  if (cached) return cached;
  const date = parseSafeDate(message.created_at);
  const next: CachedFeedMessage = {
    item: { type: 'message', id: message.id, message },
    dateKey: date ? toLocalDateKey(date) : null,
    date,
  };
  messageFeedCache.set(message, next);
  return next;
}

export function buildChatFeedItems(messages: Message[]): ChatFeedItem[] {
  const result: ChatFeedItem[] = [];
  let lastDateKey: string | null = null;

  // Walk in chronological order (oldest to newest).
  for (const message of messages) {
    const cached = toCachedFeedMessage(message);
    if (cached.dateKey && cached.date && cached.dateKey !== lastDateKey) {
      result.push({
        type: 'date_divider',
        id: `divider-${cached.dateKey}`,
        dateKey: cached.dateKey,
        label: formatDateDividerLabel(cached.date),
      });
      lastDateKey = cached.dateKey;
    }
    // Missing/invalid timestamps coalesce into the neighboring cluster:
    // no divider is inserted, the message is simply appended.
    result.push(cached.item);
  }

  // Reverse so newest items appear at index 0 for inverted FlatList.
  return result.reverse();
}
