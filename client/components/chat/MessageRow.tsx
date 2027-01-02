import React, { useCallback } from 'react';
import { View, StyleSheet } from 'react-native';
import { ChatFeedItem } from '../chat/chatFeedTypes';
import { ThemeColors, FontSizes } from '../../utils/theme';
import { AuroraTheme } from '../../hooks/useAurora';
import type { ThemeName } from '../../utils/theme';
import type { Message } from '../../types/chat';
import DateDividerPill from './DateDividerPill';
import MessageItem from './MessageItem';
import { getCachedParse } from '../../utils/parseCache';

export interface MessageRowProps {
  item: ChatFeedItem;
  colors: ThemeColors;
  sizes: FontSizes;
  aurora: AuroraTheme;
  theme?: ThemeName;
  isStreamingMessage: boolean;
  onLongPress?: (msg: Message) => void;
  onCopyText?: (text: string) => void;
  accentHex?: string;
  isLocalMode?: boolean;
  agentName?: string;
  showRaw?: boolean;
  inViewport?: boolean;
  renderSegment?: (segment: any, idx: number) => React.ReactNode;
  actionBar?: React.ReactNode;
  compilingIndicator?: React.ReactNode;
  testID?: string;
  showPerfChip?: boolean;
}

const MESSAGE_ROW_DIRECT_KEYS: ReadonlyArray<keyof MessageRowProps> = [
  'colors',
  'sizes',
  'theme',
  'isStreamingMessage',
  'onLongPress',
  'onCopyText',
  'accentHex',
  'isLocalMode',
  'agentName',
  'showRaw',
  'inViewport',
  'renderSegment',
  'actionBar',
  'compilingIndicator',
  'testID',
  'showPerfChip',
];

function isAuroraEqual(prev: AuroraTheme, next: AuroraTheme): boolean {
  if (prev === next) return true;
  return (
    prev.acc1 === next.acc1 &&
    prev.acc2 === next.acc2 &&
    prev.glow === next.glow &&
    prev.onAccent === next.onAccent
  );
}

function areMessageRowPropsEqual(prev: MessageRowProps, next: MessageRowProps): boolean {
  if (prev.item.type !== next.item.type) return false;
  if (prev.item.type === 'date_divider' && next.item.type === 'date_divider') {
    return prev.item.label === next.item.label && prev.colors === next.colors;
  }
  if (prev.item.type !== 'message' || next.item.type !== 'message') {
    return false;
  }
  const prevMsg = prev.item.message;
  const nextMsg = next.item.message;
  if (
    prevMsg.id !== nextMsg.id ||
    prevMsg.content !== nextMsg.content ||
    prevMsg.created_at !== nextMsg.created_at ||
    prevMsg.attachments !== nextMsg.attachments ||
    prevMsg.folded !== nextMsg.folded ||
    prevMsg.truncated !== nextMsg.truncated ||
    prevMsg.full_bytes !== nextMsg.full_bytes ||
    prevMsg.folded_summary?.omitted_bytes !== nextMsg.folded_summary?.omitted_bytes ||
    prevMsg.folded_summary?.tool_count !== nextMsg.folded_summary?.tool_count
  ) {
    return false;
  }
  if (!isAuroraEqual(prev.aurora, next.aurora)) {
    return false;
  }
  for (const key of MESSAGE_ROW_DIRECT_KEYS) {
    if (prev[key] !== next[key]) {
      return false;
    }
  }
  return true;
}

export const MessageRow = React.memo(
  function MessageRow(props: MessageRowProps) {
    const {
      item,
      colors,
      sizes,
      aurora,
      theme,
      isStreamingMessage,
      onLongPress,
      onCopyText,
      accentHex,
      isLocalMode,
      agentName,
      showRaw,
      inViewport,
      renderSegment,
      actionBar,
      compilingIndicator,
      testID,
      showPerfChip,
    } = props;

    const itemMessage = item.type === 'message' ? item.message : null;
    const handleLongPress = useCallback(() => {
      if (onLongPress && itemMessage) {
        onLongPress(itemMessage);
      }
    }, [onLongPress, itemMessage]);

    if (item.type === 'date_divider') {
      return <DateDividerPill label={item.label} colors={colors} />;
    }

    const message = item.message;
    const isUser = message.role === 'user';
    const { headerSegments, bubbleContent, sources } = getCachedParse(
      message.content,
      isUser,
      isStreamingMessage
    );

    return (
      <View
        testID={testID || `message-row-${message.id}`}
        style={[styles.row, isUser ? styles.userRow : styles.assistantRow]}
      >
        <MessageItem
          message={message}
          isUser={isUser}
          colors={colors}
          sizes={sizes}
          aurora={aurora}
          theme={theme}
          accentHex={accentHex || aurora.acc1}
          isLocalMode={isLocalMode}
          agentName={agentName}
          showRaw={showRaw}
          isStreaming={isStreamingMessage}
          inViewport={inViewport ?? true}
          onLongPress={onLongPress ? handleLongPress : undefined}
          onCopyText={onCopyText}
          renderSegment={renderSegment}
          headerSegments={headerSegments}
          bubbleContent={bubbleContent}
          sources={sources}
          actionBar={actionBar}
          compilingIndicator={compilingIndicator}
          showPerfChip={showPerfChip}
        />
      </View>
    );
  },
  areMessageRowPropsEqual
);

export default MessageRow;

const styles = StyleSheet.create({
  row: {
    width: '100%',
  },
  userRow: {
    alignItems: 'flex-end',
  },
  assistantRow: {
    alignItems: 'flex-start',
  },
});
