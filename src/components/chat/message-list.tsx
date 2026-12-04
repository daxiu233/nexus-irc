import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowUp,
  Loader2,
  MessageSquareDashed,
  SearchX,
} from "lucide-react";
import { DateSeparator } from "@/components/chat/date-separator";
import { MessageItem } from "@/components/chat/message-item";
import { SystemMessage } from "@/components/chat/system-message";
import { buildMessageItems, isSystemMessage, messageMatchesQuery } from "@/lib/message-grouping";
import { scrollBehavior } from "@/lib/motion";
import { useChatStore, type UnreadAnchor } from "@/stores/chat-store";
import type { Conversation, Message } from "@/types/ipc";

/** Index of the first item at/after an unread anchor, or -1. */
function anchorIndex(items: ReturnType<typeof buildMessageItems>, anchor: UnreadAnchor | null) {
  if (!anchor) return -1;
  const exact = items.findIndex(
    (item) => item.type === "message" && item.message.id === anchor.messageId,
  );
  if (exact !== -1) return exact;
  return items.findIndex(
    (item) => item.type === "message" && item.message.timestamp >= anchor.timestamp,
  );
}

function UnreadDivider() {
  return (
    <div
      className="flex items-center gap-2 px-5 pb-1 pt-2"
      role="separator"
      aria-label="以下为新消息"
    >
      <span className="h-px flex-1 bg-[var(--red)] opacity-70" />
      <span className="text-[11px] font-semibold text-[var(--red)]">新消息</span>
    </div>
  );
}

interface MessageListProps {
  conversation: Conversation;
  messages: Message[];
  ownNick: string;
  searchQuery: string;
  showSystemMessages: boolean;
  onQuote: (message: Message) => void;
}

export function MessageList({
  conversation,
  messages,
  ownNick,
  searchQuery,
  showSystemMessages,
  onQuote,
}: MessageListProps) {
  const parentRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const restoreAnchor = useRef<{ key: string | number | bigint; delta: number } | null>(null);
  const previousConversation = useRef(conversation.id);
  const [showJump, setShowJump] = useState(false);
  const [showUnreadJump, setShowUnreadJump] = useState(false);
  const [nearTop, setNearTop] = useState(false);
  const scrollFrame = useRef<number | null>(null);

  const hasMore = useChatStore(
    (state) => state.hasMoreByConversation[conversation.id] ?? false,
  );
  const loadingOlder = useChatStore(
    (state) => state.loadingOlderByConversation[conversation.id] ?? false,
  );
  const loadOlderMessages = useChatStore((state) => state.loadOlderMessages);
  const unreadAnchor = useChatStore(
    (state) =>
      state.unreadJumpTargetByConversation[conversation.id] ??
      state.unreadAnchorByConversation[conversation.id] ??
      null,
  );
  const clearUnreadAnchor = useChatStore((state) => state.clearUnreadAnchor);

  const visibleMessages = useMemo(() => {
    let list = messages;
    if (!showSystemMessages) list = list.filter((message) => !isSystemMessage(message));
    if (searchQuery.trim()) {
      list = list.filter((message) => messageMatchesQuery(message, searchQuery));
    }
    return list;
  }, [messages, searchQuery, showSystemMessages]);

  const items = useMemo(
    () => buildMessageItems(visibleMessages, { collapseSystem: true }),
    [visibleMessages],
  );
  const unreadIndex = useMemo(() => anchorIndex(items, unreadAnchor), [items, unreadAnchor]);

  // The "new messages" divider is captured when the conversation is entered
  // (or when unread messages first arrive while it is open but unfocused)
  // and stays put while reading, even after the jump button clears the anchor.
  const [divider, setDivider] = useState<{
    conversationId: string;
    anchor: UnreadAnchor | null;
  }>(() => ({ conversationId: conversation.id, anchor: unreadAnchor }));
  useEffect(() => {
    setDivider((current) => {
      if (current.conversationId !== conversation.id) {
        return { conversationId: conversation.id, anchor: unreadAnchor };
      }
      if (unreadAnchor && !current.anchor) return { ...current, anchor: unreadAnchor };
      return current;
    });
  }, [conversation.id, unreadAnchor]);
  const dividerAnchor =
    divider.conversationId === conversation.id ? divider.anchor : unreadAnchor;
  const dividerIndex = useMemo(
    () => (searchQuery.trim() ? -1 : anchorIndex(items, dividerAnchor)),
    [dividerAnchor, items, searchQuery],
  );

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => {
      const item = items[index];
      if (!item) return 54;
      if (item.type === "date") return 40;
      if (item.type === "system") return 30;
      if (item.message.translation && conversation.displayMode === "bilingual") {
        return 92;
      }
      return item.grouped ? 34 : 58;
    },
    overscan: 10,
    getItemKey: (index) => items[index]?.key ?? index,
  });

  const scrollToBottom = useCallback((smooth = false) => {
    const element = parentRef.current;
    if (!element) return;
    element.scrollTo({
      top: element.scrollHeight,
      behavior: scrollBehavior(smooth),
    });
    stickToBottom.current = true;
    setShowJump(false);
    setShowUnreadJump(false);
  }, []);

  const scrollToUnread = useCallback(() => {
    if (unreadIndex < 0) return;
    virtualizer.scrollToIndex(unreadIndex, { align: "start" });
    stickToBottom.current = false;
    setShowUnreadJump(false);
    clearUnreadAnchor(conversation.id);
  }, [clearUnreadAnchor, conversation.id, unreadIndex, virtualizer]);

  useEffect(() => {
    const conversationChanged = previousConversation.current !== conversation.id;
    previousConversation.current = conversation.id;
    if (conversationChanged) stickToBottom.current = true;

    const frame = window.requestAnimationFrame(() => {
      if (stickToBottom.current || conversationChanged) scrollToBottom();
      // Content may not fill the viewport yet: refresh overlay state.
      updateScrollStateRef.current();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [conversation.id, items.length, scrollToBottom]);

  // Keep pinned to the bottom when either the viewport or the content
  // changes size (e.g. a translation arrives and grows the last message).
  // Observing only the scroll container missed content growth.
  useEffect(() => {
    const element = parentRef.current;
    const content = contentRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!stickToBottom.current) return;
      window.requestAnimationFrame(() => scrollToBottom());
    });
    observer.observe(element);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [scrollToBottom]);

  const totalSize = virtualizer.getTotalSize();
  useEffect(() => {
    if (!stickToBottom.current) return;
    const frame = window.requestAnimationFrame(() => {
      if (stickToBottom.current) scrollToBottom();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [scrollToBottom, totalSize]);

  // Restore the reading position after older messages are prepended, so the
  // view does not jump to the top of the newly loaded batch.
  const loadOlder = useCallback(async () => {
    const element = parentRef.current;
    if (!element || loadingOlder || !hasMore) return;
    const first = virtualizer
      .getVirtualItems()
      .find((virtualItem) => virtualItem.end > element.scrollTop);
    restoreAnchor.current = first
      ? { key: first.key, delta: element.scrollTop - first.start }
      : null;
    stickToBottom.current = false;
    await loadOlderMessages(conversation.id);
  }, [conversation.id, hasMore, loadOlderMessages, loadingOlder, virtualizer]);

  useLayoutEffect(() => {
    const anchor = restoreAnchor.current;
    if (!anchor) return;
    const index = items.findIndex((item) => item.key === anchor.key);
    if (index < 0) return;
    restoreAnchor.current = null;
    if (index === 0) return;
    const offset = virtualizer.getOffsetForIndex(index, "start")?.[0];
    if (offset == null) return;
    virtualizer.scrollToOffset(offset + anchor.delta);
  }, [items, virtualizer]);

  useEffect(() => {
    restoreAnchor.current = null;
  }, [conversation.id]);

  // Jump to the newest hit when the query changes, but not on every new
  // message while searching (that kept yanking the view back).
  const itemCountRef = useRef(items.length);
  itemCountRef.current = items.length;
  useEffect(() => {
    if (!searchQuery.trim()) return;
    const frame = window.requestAnimationFrame(() => {
      const last = itemCountRef.current - 1;
      if (last < 0) return;
      virtualizer.scrollToIndex(last, { align: "end" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [searchQuery, virtualizer]);

  // Only booleans go into state, and at most once per frame: storing the raw
  // scrollTop re-rendered the whole list on every scroll event.
  const updateScrollState = useCallback(() => {
    const element = parentRef.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    const bottom = distance < 90;
    stickToBottom.current = bottom;
    setShowJump(distance > 220);
    setNearTop(element.scrollTop < 160);
    const unreadOffset =
      unreadIndex >= 0
        ? (virtualizer.getOffsetForIndex(unreadIndex, "start")?.[0] ?? null)
        : null;
    setShowUnreadJump(
      !bottom && unreadOffset !== null && unreadOffset < element.scrollTop - 1,
    );
    // Auto-load older history when the user scrolls near the top.
    if (element.scrollTop < 120 && hasMore && !loadingOlder && !searchQuery.trim()) {
      void loadOlder();
    }
  }, [hasMore, loadOlder, loadingOlder, searchQuery, unreadIndex, virtualizer]);

  const updateScrollStateRef = useRef(updateScrollState);
  updateScrollStateRef.current = updateScrollState;

  const handleScroll = () => {
    if (scrollFrame.current !== null) return;
    scrollFrame.current = window.requestAnimationFrame(() => {
      scrollFrame.current = null;
      updateScrollState();
    });
  };

  useEffect(
    () => () => {
      if (scrollFrame.current !== null) window.cancelAnimationFrame(scrollFrame.current);
    },
    [],
  );

  // The unread target can change without a scroll (anchor cleared, list grew).
  useEffect(() => {
    if (unreadIndex < 0) setShowUnreadJump(false);
  }, [unreadIndex]);

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={parentRef}
        className="scroll-thin absolute inset-0 overflow-y-auto overscroll-contain"
        onScroll={handleScroll}
        role="region"
        aria-label={`${conversation.name} 的消息`}
        tabIndex={0}
      >
        <div
          ref={contentRef}
          style={{
            height: `${totalSize}px`,
            position: "relative",
            width: "100%",
          }}
        >
          {virtualizer.getVirtualItems().map((virtualItem) => {
            const item = items[virtualItem.index];
            if (!item) return null;

            return (
              <div
                key={item.key}
                ref={virtualizer.measureElement}
                data-index={virtualItem.index}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${virtualItem.start}px)`,
                }}
              >
                {virtualItem.index === dividerIndex ? <UnreadDivider /> : null}
                {item.type === "date" ? (
                  <DateSeparator label={item.label} timestamp={item.timestamp} />
                ) : item.type === "system" ? (
                  <SystemMessage messages={item.messages} />
                ) : (
                  <MessageItem
                    message={item.message}
                    conversation={conversation}
                    grouped={item.grouped && virtualItem.index !== dividerIndex}
                    ownNick={ownNick}
                    onQuote={onQuote}
                  />
                )}
              </div>
            );
          })}
        </div>

        {items.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-8 py-16 text-center">
            {searchQuery.trim() ? (
              <>
                <SearchX className="h-7 w-7 text-[var(--text-quaternary)]" strokeWidth={1.4} />
                <div className="text-[12.5px] font-medium text-[var(--text-secondary)]">
                  没有匹配 “{searchQuery}” 的消息
                </div>
                <div className="text-[11px] text-[var(--text-tertiary)]">
                  尝试更短的关键词，或按 Esc 关闭搜索
                </div>
              </>
            ) : (
              <>
                <MessageSquareDashed
                  className="h-7 w-7 text-[var(--text-quaternary)]"
                  strokeWidth={1.4}
                />
                <div className="text-[12.5px] font-medium text-[var(--text-secondary)]">
                  这里还没有消息
                </div>
                <div className="text-[11px] text-[var(--text-tertiary)]">
                  在下方输入内容，开始对话
                </div>
              </>
            )}
          </div>
        ) : null}
      </div>

      {/* Soft fade under the header so a half-scrolled message does not
          look clipped by the topic bar. */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 z-10 h-2 bg-gradient-to-b from-[var(--bg-main)] to-transparent"
        aria-hidden="true"
      />

      {/* Floating overlay outside the scroll container: a sticky element
          inside it added ~40px before the virtual rows that the virtualizer
          did not know about, offsetting scrollToIndex and the unread jump. */}
      {hasMore && (nearTop || loadingOlder) ? (
        <div className="pointer-events-none absolute inset-x-0 top-2 z-20 flex justify-center">
          <button
            type="button"
            className="ui-text-button pointer-events-auto h-6 bg-[var(--bg-elevated)] px-2.5 text-[10.5px] shadow-sm"
            disabled={loadingOlder}
            onClick={() => void loadOlder()}
          >
            {loadingOlder ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : null}
            {loadingOlder ? "正在加载…" : "加载更早消息"}
          </button>
        </div>
      ) : null}

      {showUnreadJump || showJump ? (
        <div className="absolute bottom-4 right-5 z-20 flex flex-col items-end gap-2">
          {showUnreadJump ? (
            <button
              type="button"
              className="flex h-7 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-[10.5px] font-medium text-[var(--text-secondary)] shadow-[var(--shadow-popover)] hover:text-[var(--text-primary)]"
              onClick={scrollToUnread}
              aria-label="跳到第一条未读消息"
            >
              <ArrowUp className="h-3 w-3" />
              跳到第一条未读
            </button>
          ) : null}
          {showJump ? (
            <button
              type="button"
              className="flex h-7 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-[10.5px] font-medium text-[var(--text-secondary)] shadow-[var(--shadow-popover)] hover:text-[var(--text-primary)]"
              onClick={() => scrollToBottom(true)}
              aria-label="跳到最新消息"
            >
              <ArrowDown className="h-3 w-3" />
              最新消息
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
