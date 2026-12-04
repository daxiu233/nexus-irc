import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Hash,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  WifiOff,
} from "lucide-react";
import { ChatHeader } from "@/components/chat/chat-header";
import { Composer } from "@/components/chat/composer";
import { MessageList } from "@/components/chat/message-list";
import { messageMatchesQuery } from "@/lib/message-grouping";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import type { Message } from "@/types/ipc";
import { isImeComposing } from "@/lib/composer";

const EMPTY_MESSAGES: Message[] = [];

function LoadingWorkspace() {
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy="true" aria-label="正在加载工作区">
      <div className="flex h-[calc(var(--pane-header-height)+1px)] items-center gap-3 border-b border-[var(--border-subtle)] px-4">
        <span className="h-6 w-6 animate-pulse rounded-md bg-[var(--bg-hover)]" />
        <span className="h-3 w-32 animate-pulse rounded bg-[var(--bg-hover)]" />
        <span className="h-3 w-16 animate-pulse rounded bg-[var(--bg-hover)]" />
      </div>
      <div className="flex-1 space-y-5 overflow-hidden px-5 py-6">
        {[0, 1, 2, 3, 4, 5].map((row) => (
          <div key={row} className="flex gap-3">
            <span className="h-[30px] w-[30px] shrink-0 animate-pulse rounded-full bg-[var(--bg-hover)]" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex gap-2">
                <span className="h-2.5 w-20 animate-pulse rounded bg-[var(--bg-hover)]" />
                <span className="h-2.5 w-10 animate-pulse rounded bg-[var(--bg-hover)]" />
              </div>
              <span
                className="block h-3 animate-pulse rounded bg-[var(--bg-hover)]"
                style={{ width: `${52 + ((row * 17) % 38)}%` }}
              />
              {row % 3 === 0 ? (
                <span className="block h-2.5 w-[68%] animate-pulse rounded bg-[var(--bg-hover)]" />
              ) : null}
            </div>
          </div>
        ))}
      </div>
      <div className="px-4 pb-4">
        <div className="h-[74px] animate-pulse rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]" />
      </div>
    </div>
  );
}

function WelcomeState() {
  const openOnboarding = useAppStore((state) => state.openOnboarding);
  const setJoinDialogOpen = useAppStore((state) => state.setJoinDialogOpen);
  const servers = useChatStore((state) => state.servers);

  return (
    <div className="empty-state">
      <div className="relative mb-5 grid h-16 w-16 place-items-center rounded-[18px] border border-[var(--border)] bg-[var(--bg-elevated)] shadow-sm">
        <MessageSquare className="h-7 w-7 text-[var(--accent)]" strokeWidth={1.6} />
        <span className="absolute -bottom-1 -right-1 grid h-6 w-6 place-items-center rounded-full border-2 border-[var(--bg-main)] bg-[var(--accent)] text-[8px] font-bold text-white">
          IRC
        </span>
      </div>
      <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
        欢迎使用 Nexus IRC
      </h2>
      <p className="mt-1.5 max-w-[380px] text-[12px] leading-5 text-[var(--text-tertiary)]">
        连接社区，开始交流。添加你的第一个 IRC 网络，或者先在演示数据中浏览界面。
      </p>
      <div className="mt-5 flex items-center gap-2">
        <button
          type="button"
          className="ui-text-button"
          data-variant="primary"
          onClick={() => openOnboarding(0)}
        >
          <Plus className="h-3.5 w-3.5" />
          添加 IRC 网络
        </button>
        {servers.length > 0 ? (
          <button
            type="button"
            className="ui-text-button"
            onClick={() => setJoinDialogOpen(true)}
          >
            加入频道
          </button>
        ) : null}
      </div>
      <div className="mt-6 grid grid-cols-3 gap-2 text-left">
        {[
          ["多网络", "同时连接 Libera、OFTC"],
          ["双语消息", "原文永不丢失"],
          ["快捷操作", "⌘K 搜索与跳转"],
        ].map(([title, detail]) => (
          <div
            key={title}
            className="w-[150px] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5"
          >
            <div className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
              {title}
            </div>
            <div className="mt-0.5 text-[9.5px] leading-4 text-[var(--text-tertiary)]">
              {detail}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function NoConversationState() {
  const openOnboarding = useAppStore((state) => state.openOnboarding);
  const setJoinDialogOpen = useAppStore((state) => state.setJoinDialogOpen);

  return (
    <div className="empty-state">
      <div className="mb-4 grid h-12 w-12 place-items-center rounded-[14px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
        <Hash className="h-5 w-5 text-[var(--text-tertiary)]" strokeWidth={1.7} />
      </div>
      <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
        选择一个频道开始
      </h2>
      <p className="mt-1 max-w-[320px] text-[11.5px] leading-5 text-[var(--text-tertiary)]">
        从左侧选择频道或私信，也可以加入一个新的频道。
      </p>
      <div className="mt-4 flex gap-2">
        <button
          type="button"
          className="ui-text-button"
          data-variant="primary"
          onClick={() => setJoinDialogOpen(true)}
        >
          <Plus className="h-3.5 w-3.5" />
          加入频道
        </button>
        <button
          type="button"
          className="ui-text-button"
          onClick={() => openOnboarding(0)}
        >
          添加网络
        </button>
      </div>
    </div>
  );
}

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="empty-state">
      <div className="mb-4 grid h-12 w-12 place-items-center rounded-[14px] border border-[var(--red)]/20 bg-[var(--bg-message-mention)] text-[var(--red)]">
        <AlertCircle className="h-5 w-5" strokeWidth={1.7} />
      </div>
      <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
        无法加载工作区
      </h2>
      <p className="mt-1 max-w-[360px] break-words text-[11.5px] leading-5 text-[var(--text-tertiary)]">
        {message}
      </p>
      <button
        type="button"
        className="ui-text-button mt-4"
        onClick={onRetry}
      >
        <RefreshCw className="h-3.5 w-3.5" />
        重试
      </button>
    </div>
  );
}

function ConnectionBanner({ serverId }: { serverId: string }) {
  const server = useChatStore((state) =>
    state.servers.find((entry) => entry.config.id === serverId),
  );
  const connectServer = useChatStore((state) => state.connectServer);
  if (!server) return null;
  const state = server.status.state;
  if (state === "connected" || state === "connecting" || state === "authenticating") {
    return null;
  }

  return (
    <div className="flex flex-none items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-message-mention)] px-4 py-1.5 text-[10.5px] text-[var(--orange)]">
      <WifiOff className="h-3 w-3 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        {server.status.message ??
          (state === "reconnecting"
            ? `${server.config.name} 正在重连…`
            : `${server.config.name} 已断开`)}
      </span>
      {state === "reconnecting" ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : (
        <button
          type="button"
          className="rounded px-1.5 py-0.5 font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)]"
          onClick={() => {
            void connectServer(serverId);
          }}
        >
          重新连接
        </button>
      )}
    </div>
  );
}

export function ChatWorkspace() {
  const activeConversationId = useChatStore((state) => state.activeConversationId);
  const conversations = useChatStore((state) => state.conversations);
  const servers = useChatStore((state) => state.servers);
  // Subscribe only to the active conversation's slices: a message or member
  // change in another channel must not re-render this one.
  const messages = useChatStore((state) =>
    state.activeConversationId
      ? (state.messagesByConversation[state.activeConversationId] ?? EMPTY_MESSAGES)
      : EMPTY_MESSAGES,
  );
  const memberCount = useChatStore((state) =>
    state.activeConversationId
      ? (state.membersByConversation[state.activeConversationId]?.length ?? 0)
      : 0,
  );
  const loading = useChatStore((state) => state.loading);
  const error = useChatStore((state) => state.error);
  const messagesLoading = useChatStore((state) =>
    state.activeConversationId
      ? (state.loadingByConversation[state.activeConversationId] ?? false)
      : false,
  );
  const conversationError = useChatStore((state) =>
    state.activeConversationId
      ? (state.errorByConversation[state.activeConversationId] ?? null)
      : null,
  );
  const initialize = useChatStore((state) => state.initialize);
  const ensureMessages = useChatStore((state) => state.ensureMessages);
  const showSystemMessages = useAppStore((state) => state.showSystemMessages);
  const insertIntoComposer = useAppStore((state) => state.insertIntoComposer);
  const searchRequest = useAppStore((state) => state.conversationSearchRequest);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const previousConversation = useRef<string | null>(null);
  const handledSearchRequest = useRef<number | null>(null);

  const conversation = conversations.find((entry) => entry.id === activeConversationId);
  const server = servers.find((entry) => entry.config.id === conversation?.serverId);
  const conversationId = conversation?.id ?? null;

  // Stable across renders so memo(MessageItem) is not invalidated.
  const handleQuote = useCallback(
    (message: Message) => {
      if (!conversationId) return;
      const sender = message.sender ?? "系统";
      const text = message.content.replace(/\s+/g, " ").slice(0, 400);
      insertIntoComposer(conversationId, `${sender}: ${text}`);
    },
    [conversationId, insertIntoComposer],
  );

  useEffect(() => {
    if (previousConversation.current !== activeConversationId) {
      previousConversation.current = activeConversationId;
      setSearchOpen(false);
      setSearchQuery("");
    }
  }, [activeConversationId]);

  useEffect(() => {
    if (
      !searchRequest ||
      !activeConversationId ||
      searchRequest.conversationId !== activeConversationId ||
      handledSearchRequest.current === searchRequest.id
    ) {
      return;
    }
    handledSearchRequest.current = searchRequest.id;
    setSearchOpen(true);
    setSearchQuery(searchRequest.query);
  }, [activeConversationId, searchRequest]);

  useEffect(() => {
    if (!searchOpen) return;
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || isImeComposing(event)) return;
      setSearchOpen(false);
      setSearchQuery("");
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [searchOpen]);

  const resultCount = useMemo(() => {
    if (!searchQuery.trim()) return 0;
    return messages.filter((message) => messageMatchesQuery(message, searchQuery)).length;
  }, [messages, searchQuery]);

  if (loading) return <LoadingWorkspace />;

  if (error && conversations.length === 0) {
    return (
      <div className="chat-workspace">
        <ErrorState message={error} onRetry={() => void initialize()} />
      </div>
    );
  }

  if (conversations.length === 0) {
    return (
      <div className="chat-workspace">
        <WelcomeState />
      </div>
    );
  }

  if (!conversation) {
    return (
      <div className="chat-workspace">
        <NoConversationState />
      </div>
    );
  }

  return (
    <main className="chat-workspace" aria-label={`${conversation.name} 聊天区`}>
      <ChatHeader
        conversation={conversation}
        server={server}
        memberCount={memberCount}
        searchOpen={searchOpen}
        searchQuery={searchQuery}
        resultCount={resultCount}
        onToggleSearch={() => {
          setSearchOpen((open) => {
            if (open) setSearchQuery("");
            return !open;
          });
        }}
        onSearchChange={setSearchQuery}
        onCloseSearch={() => {
          setSearchOpen(false);
          setSearchQuery("");
        }}
      />

      {messagesLoading && messages.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-[11px] text-[var(--text-tertiary)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          正在加载消息…
        </div>
      ) : conversationError && messages.length === 0 ? (
        <ErrorState
          message={conversationError}
          onRetry={() => void ensureMessages(conversation.id)}
        />
      ) : (
        <MessageList
          conversation={conversation}
          messages={messages}
          ownNick={server?.config.nick ?? ""}
          searchQuery={searchQuery}
          showSystemMessages={showSystemMessages}
          onQuote={handleQuote}
        />
      )}

      <ConnectionBanner serverId={conversation.serverId} />

      <Composer key={conversation.id} conversation={conversation} />
    </main>
  );
}
