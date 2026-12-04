import { create } from "zustand";
import * as api from "@/services/api";
import { useAppStore } from "@/stores/app-store";
import { useComposerStore } from "@/stores/composer-store";
import { mergeMessageSegments, parseSegmentMsgid } from "@/lib/message-segments";
import { parseSlashCommand } from "@/lib/commands";
import { ircLower, isMentioned } from "@/lib/irc";
import { applyMemberDelta as applyMemberDeltaToList } from "@/lib/members";

export { ircLower };
import type {
  Conversation,
  ConnectionStatus,
  Member,
  Message,
  ProviderConfig,
  ProviderHealth,
  ServerConfig,
  ServerView,
  TranslationView,
} from "@/types/ipc";

export interface UnreadAnchor {
  messageId: string;
  timestamp: number;
}

interface ChatState {
  servers: ServerView[];
  conversations: Conversation[];
  providers: ProviderConfig[];
  providerHealth: Record<string, ProviderHealth>;
  messagesByConversation: Record<string, Message[]>;
  messagesLoaded: Record<string, boolean>;
  membersByConversation: Record<string, Member[]>;
  hasMoreByConversation: Record<string, boolean>;
  activeServerId: string | null;
  activeConversationId: string | null;
  lastConversationByServer: Record<string, string>;
  unreadAnchorByConversation: Record<string, UnreadAnchor>;
  unreadJumpTargetByConversation: Record<string, UnreadAnchor>;
  loading: boolean;
  initializing: boolean;
  initialized: boolean;
  /** Initial message load in flight, per conversation. */
  loadingByConversation: Record<string, boolean>;
  /** Last message-load error, per conversation. */
  errorByConversation: Record<string, string>;
  loadingOlderByConversation: Record<string, boolean>;
  /** Workspace bootstrap error (not tied to any conversation). */
  error: string | null;
  initialize: () => Promise<void>;
  reload: () => Promise<void>;
  selectConversation: (conversationId: string) => Promise<void>;
  selectServer: (serverId: string) => Promise<void>;
  openDirectMessage: (nick: string, serverId?: string) => Promise<void>;
  ensureMessages: (conversationId: string) => Promise<void>;
  loadOlderMessages: (conversationId: string) => Promise<void>;
  sendMessage: (text: string, kindOverride?: Message["kind"]) => Promise<boolean>;
  joinChannel: (serverId: string, channel: string) => Promise<boolean>;
  leaveChannel: (conversationId: string) => Promise<void>;
  connectServer: (serverId: string) => Promise<void>;
  disconnectServer: (serverId: string) => Promise<void>;
  deleteServer: (serverId: string) => Promise<void>;
  retranslateMessage: (messageId: string) => Promise<void>;
  setDisplayMode: (conversationId: string, mode: Conversation["displayMode"]) => void;
  toggleFavorite: (conversationId: string) => void;
  toggleTranslation: (conversationId: string) => void;
  clearUnreadAnchor: (conversationId: string) => void;
  reorderConversations: (serverId: string, orderedIds: string[]) => Promise<void>;
  updateConnection: (status: ConnectionStatus) => void;
  updateServerConfig: (server: ServerConfig) => void;
  appendMessage: (message: Message) => void;
  updateTranslation: (messageId: string, translation: TranslationView) => void;
  upsertConversation: (conversation: Conversation) => void;
  updateMembers: (conversationId: string, members: Member[]) => void;
  applyMemberDelta: (conversationId: string, upserted: Member[], removed: string[]) => void;
  resyncMembers: () => Promise<void>;
  updateProviderHealth: (health: ProviderHealth) => void;
  addServer: (server: ServerView) => void;
  updateConversationSettings: (
    conversationId: string,
    patch: Partial<
      Pick<
        Conversation,
        | "translationEnabled"
        | "targetLang"
        | "displayMode"
        | "providerId"
        | "contextEnabled"
        | "topic"
      >
    >,
  ) => void;
  upsertProvider: (provider: ProviderConfig) => void;
  removeProvider: (providerId: string) => void;
  addProvider: (provider: ProviderConfig) => void;
  markServerRead: (serverId: string) => void;
  /** Clear unread state of the active conversation (e.g. when the window regains focus). */
  markActiveConversationRead: () => void;
  /** Clear a conversation's unread state without opening it ("mark as read"). */
  markConversationRead: (conversationId: string) => void;
}

/** Id prefix for DMs opened locally before the backend knows about them. */
export const LOCAL_DM_PREFIX = "local-dm:";

/** Delay before a read marker is written, so a burst of messages is one write. */
export const READ_MARKER_DEBOUNCE_MS = 500;
const pendingReadMarkers = new Map<string, ReturnType<typeof setTimeout>>();

/** Persists "read up to now" for a conversation (debounced, fire-and-forget). */
function persistReadMarker(conversationId: string): void {
  if (conversationId.startsWith(LOCAL_DM_PREFIX)) return;
  const pending = pendingReadMarkers.get(conversationId);
  if (pending) clearTimeout(pending);
  pendingReadMarkers.set(
    conversationId,
    setTimeout(() => {
      pendingReadMarkers.delete(conversationId);
      void api.markRead(conversationId).catch((error: unknown) => {
        console.warn("failed to persist read marker", error);
      });
    }, READ_MARKER_DEBOUNCE_MS),
  );
}

function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    return String(error.message);
  }
  return "发生了未知错误";
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

/**
 * Message ids per message array, built lazily and handed forward to the next
 * array on append, so dedupe and lookups are O(1) instead of scanning a long
 * history on every incoming line.
 */
const messageIdIndex = new WeakMap<Message[], Set<string>>();

function idsOf(messages: Message[]): Set<string> {
  let ids = messageIdIndex.get(messages);
  if (!ids) {
    ids = new Set(messages.map((message) => message.id));
    messageIdIndex.set(messages, ids);
  }
  return ids;
}

export const MAX_INACTIVE_CONVERSATION_MESSAGES = 500;
export const MAX_ACTIVE_CONVERSATION_MESSAGES = 1500;

/**
 * Append one message, merging segments only at the tail: the existing list
 * is already merged, so only a trailing run of the same segment id can change.
 */
export function appendToMessages(
  existing: Message[],
  message: Message,
  maxLength?: number,
): Message[] {
  const ids = idsOf(existing);
  const last = existing[existing.length - 1];
  let next: Message[];

  if (!last || message.timestamp >= last.timestamp) {
    const segment = parseSegmentMsgid(message.serverMsgid);
    let start = existing.length;
    if (segment) {
      while (
        start > 0 &&
        parseSegmentMsgid(existing[start - 1]!.serverMsgid)?.id === segment.id
      ) {
        start -= 1;
      }
    }
    const tail = mergeMessageSegments([...existing.slice(start), message]);
    next =
      start === existing.length ? [...existing, ...tail] : [...existing.slice(0, start), ...tail];
  } else {
    // History replay (e.g. CHATHISTORY) can arrive after a newer live JOIN/NOTICE;
    // insert at the chronological position and re-merge segments.
    let insertAt = existing.findIndex((item) => item.timestamp > message.timestamp);
    if (insertAt < 0) insertAt = existing.length;
    const inserted = [
      ...existing.slice(0, insertAt),
      message,
      ...existing.slice(insertAt),
    ];
    next = mergeMessageSegments(inserted);
  }

  if (maxLength && next.length > maxLength) {
    const trimmed = next.slice(next.length - maxLength);
    messageIdIndex.set(
      trimmed,
      new Set(trimmed.map((item) => item.id)),
    );
    return trimmed;
  }
  ids.add(message.id);
  if (next.length !== existing.length + 1) {
    messageIdIndex.set(
      next,
      new Set(next.map((item) => item.id)),
    );
  } else {
    messageIdIndex.set(next, ids);
  }
  return next;
}

function makeConversation(serverId: string, name: string): Conversation {
  const app = useAppStore.getState();
  return {
    id: `${serverId}-${name.replace(/^#/, "").replace(/[^\w-]/g, "-")}-${Date.now()}`,
    serverId,
    kind: "channel",
    name,
    nameKey: name.toLocaleLowerCase(),
    topic: "新加入的频道",
    isJoined: true,
    isFavorite: false,
    sortOrder: 99,
    unreadCount: 0,
    mentionCount: 0,
    translationEnabled: app.defaultTranslationEnabled,
    targetLang: app.defaultTargetLang,
    displayMode: app.defaultDisplayMode,
    providerId: "provider-deepl",
    contextEnabled: true,
  };
}

const retranslationSamples: Record<string, string> = {
  "rust-05": "夜间版编译器在 macOS 上仍然拒绝第四个示例。",
  "rust-14": "队列背压问题修好了吗？我们的 Provider 适配器仍偶尔收到 429。",
  "rust-20": "我回来了。超时是我这边的问题——酒店 Wi-Fi。我错过了什么？",
  "rust-21": "主要是在讨论队列语义，以及一段关于颜色格式的冗长讨论。总结在 #nexus-dev。",
};

function successfulTranslation(message: Message): TranslationView {
  return {
    status: "success",
    content:
      retranslationSamples[message.id] ??
      (message.translation?.content
        ? `${message.translation.content}（已更新）`
        : `已重新生成译文：${message.content}`),
    providerId: "provider-deepl",
    providerName: "DeepL",
    sourceLang: /[\u3400-\u9fff]/.test(message.content) ? "ZH" : "EN",
    targetLang: message.translation?.targetLang ?? "zh-CN",
    error: null,
    model: "deepl-v3",
  };
}

export const useChatStore = create<ChatState>()((set, get) => ({
  servers: [],
  conversations: [],
  providers: [],
  providerHealth: {},
  messagesByConversation: {},
  messagesLoaded: {},
  membersByConversation: {},
  hasMoreByConversation: {},
  activeServerId: null,
  activeConversationId: null,
  lastConversationByServer: {},
  unreadAnchorByConversation: {},
  unreadJumpTargetByConversation: {},
  loading: true,
  initializing: false,
  initialized: false,
  loadingByConversation: {},
  errorByConversation: {},
  loadingOlderByConversation: {},
  error: null,

  initialize: async () => {
    if (get().initialized || get().initializing) return;
    set({ initializing: true, loading: true, error: null });

    try {
      const bootstrap = await api.getBootstrap();
      const lastConversation = bootstrap.conversations.find(
        (conversation) => conversation.id === bootstrap.preferences.lastConversationId,
      );
      const firstConversation = lastConversation ?? bootstrap.conversations[0] ?? null;
      const activeServerId =
        firstConversation?.serverId ??
        bootstrap.servers[0]?.config.id ??
        null;
      const lastByServer = Object.fromEntries(
        bootstrap.servers.map((server) => {
          const first = bootstrap.conversations.find(
            (conversation) => conversation.serverId === server.config.id,
          );
          return [server.config.id, first?.id ?? ""];
        }),
      );

      set({
        servers: bootstrap.servers,
        conversations: bootstrap.conversations,
        providers: bootstrap.providers,
        activeServerId,
        activeConversationId: firstConversation?.id ?? null,
        lastConversationByServer: lastByServer,
        loading: false,
        initialized: true,
        initializing: false,
      });
      useAppStore.getState().applyPreferences({
        ...bootstrap.preferences,
        theme: api.isDemoMode()
          ? useAppStore.getState().theme
          : bootstrap.preferences.theme,
      });

      if (firstConversation) {
        await get().ensureMessages(firstConversation.id);
      }

      void api
        .getProviderHealth()
        .then((health) => {
          set({
            providerHealth: Object.fromEntries(
              health.map((entry) => [entry.providerId, entry]),
            ),
          });
        })
        .catch(() => {
          // Health checks are non-blocking and may not exist in early backend builds.
        });
    } catch (error) {
      set({
        loading: false,
        initializing: false,
        initialized: false,
        error: errorMessage(error),
      });
    }
  },

  reload: async () => {
    set({ initialized: false, initializing: false, loading: true, error: null });
    await get().initialize();
  },

  selectConversation: async (conversationId) => {
    const conversation = get().conversations.find((entry) => entry.id === conversationId);
    if (!conversation) return;

    set((state) => {
      const anchor = state.unreadAnchorByConversation[conversationId];
      const unreadAnchorByConversation = { ...state.unreadAnchorByConversation };
      delete unreadAnchorByConversation[conversationId];
      const unreadJumpTargetByConversation = {
        ...state.unreadJumpTargetByConversation,
      };
      if (anchor) unreadJumpTargetByConversation[conversationId] = anchor;

      return {
        activeConversationId: conversationId,
        activeServerId: conversation.serverId,
        lastConversationByServer: {
          ...state.lastConversationByServer,
          [conversation.serverId]: conversationId,
        },
        unreadAnchorByConversation,
        unreadJumpTargetByConversation,
        conversations: state.conversations.map((entry) =>
          entry.id === conversationId
            ? { ...entry, unreadCount: 0, mentionCount: 0 }
            : entry,
        ),
      };
    });

    get().markServerRead(conversation.serverId);
    persistReadMarker(conversationId);
    await get().ensureMessages(conversationId);
  },

  selectServer: async (serverId) => {
    const state = get();
    const remembered = state.lastConversationByServer[serverId];
    const conversation =
      state.conversations.find((entry) => entry.id === remembered) ??
      state.conversations.find((entry) => entry.serverId === serverId);

    if (conversation) {
      await state.selectConversation(conversation.id);
      return;
    }

    set({ activeServerId: serverId, activeConversationId: null });
  },

  openDirectMessage: async (nick, serverIdOverride) => {
    const state = get();
    const target = nick.trim();
    if (!target) return;
    const serverId =
      serverIdOverride ?? state.activeServerId ?? state.servers[0]?.config.id;
    if (!serverId) return;
    const key = ircLower(target);
    const existing = state.conversations.find(
      (conversation) =>
        conversation.kind === "dm" &&
        conversation.serverId === serverId &&
        ircLower(conversation.nameKey || conversation.name) === key,
    );
    if (existing) {
      await state.selectConversation(existing.id);
      return;
    }

    // Create the DM locally so the user can start it without waiting for the
    // peer. The backend assigns the real id once the first message goes out;
    // upsertConversation then swaps this placeholder for it.
    const app = useAppStore.getState();
    const dm: Conversation = {
      id: `${LOCAL_DM_PREFIX}${serverId}:${key}`,
      serverId,
      kind: "dm",
      name: target,
      nameKey: key,
      topic: null,
      isJoined: true,
      isFavorite: false,
      sortOrder: 100,
      unreadCount: 0,
      mentionCount: 0,
      translationEnabled: false,
      targetLang: app.defaultTargetLang,
      displayMode: app.defaultDisplayMode,
      providerId: null,
      contextEnabled: false,
    };
    set((current) => ({
      conversations: [...current.conversations, dm],
      messagesByConversation: { ...current.messagesByConversation, [dm.id]: [] },
      messagesLoaded: { ...current.messagesLoaded, [dm.id]: true },
      membersByConversation: { ...current.membersByConversation, [dm.id]: [] },
    }));
    await get().selectConversation(dm.id);
  },

  ensureMessages: async (conversationId) => {
    if (get().messagesLoaded[conversationId]) return;
    if (get().loadingByConversation[conversationId]) return;
    set((state) => ({
      loadingByConversation: { ...state.loadingByConversation, [conversationId]: true },
    }));

    try {
      const [page, members] = await Promise.all([
        api.listMessages(conversationId),
        api.listMembers(conversationId),
      ]);
      set((state) => {
        const existing = state.messagesByConversation[conversationId] ?? [];
        const known = new Set(existing.map((message) => message.id));
        const merged = mergeMessageSegments(
          [
            ...page.messages.filter((message) => !known.has(message.id)),
            ...existing,
          ].sort((a, b) => a.timestamp - b.timestamp),
        );
        return {
          messagesByConversation: {
            ...state.messagesByConversation,
            [conversationId]: merged,
          },
          messagesLoaded: {
            ...state.messagesLoaded,
            [conversationId]: true,
          },
          hasMoreByConversation: {
            ...state.hasMoreByConversation,
            [conversationId]: page.hasMore,
          },
          membersByConversation: {
            ...state.membersByConversation,
            [conversationId]: members,
          },
          loadingByConversation: withoutKey(state.loadingByConversation, conversationId),
          errorByConversation: withoutKey(state.errorByConversation, conversationId),
        };
      });
    } catch (error) {
      set((state) => ({
        loadingByConversation: withoutKey(state.loadingByConversation, conversationId),
        errorByConversation: {
          ...state.errorByConversation,
          [conversationId]: errorMessage(error),
        },
      }));
      useAppStore.getState().pushToast(errorMessage(error), "error");
    }
  },

  loadOlderMessages: async (conversationId) => {
    const state = get();
    if (
      state.loadingOlderByConversation[conversationId] ||
      !state.hasMoreByConversation[conversationId]
    ) {
      return;
    }
    const existing = state.messagesByConversation[conversationId] ?? [];
    const oldest = existing[0]?.timestamp;
    if (!oldest) return;

    set((current) => ({
      loadingOlderByConversation: {
        ...current.loadingOlderByConversation,
        [conversationId]: true,
      },
    }));
    try {
      const page = await api.listMessages(conversationId, {
        limit: 100,
        before: oldest,
      });
      set((current) => {
        const currentMessages = current.messagesByConversation[conversationId] ?? [];
        const known = new Set(currentMessages.map((message) => message.id));
        const older = page.messages.filter((message) => !known.has(message.id));
        return {
          messagesByConversation: {
            ...current.messagesByConversation,
            [conversationId]: mergeMessageSegments([
              ...older,
              ...currentMessages,
            ]),
          },
          hasMoreByConversation: {
            ...current.hasMoreByConversation,
            [conversationId]: page.hasMore,
          },
          loadingOlderByConversation: withoutKey(
            current.loadingOlderByConversation,
            conversationId,
          ),
        };
      });
    } catch (error) {
      set((current) => ({
        loadingOlderByConversation: withoutKey(
          current.loadingOlderByConversation,
          conversationId,
        ),
      }));
      useAppStore.getState().pushToast(errorMessage(error), "error");
    }
  },

  sendMessage: async (text, kindOverride) => {
    const trimmed = text.trim();
    if (!trimmed) return false;

    const conversation = get().conversations.find(
      (entry) => entry.id === get().activeConversationId,
    );
    if (!conversation) return false;

    if (!kindOverride && trimmed.startsWith("//")) {
      // "//text" escapes a leading slash and is sent as a normal message.
      return get().sendMessage(trimmed.slice(1), "privmsg");
    }

    const command = kindOverride
      ? null
      : parseSlashCommand(trimmed, { target: conversation.name, kind: conversation.kind });

    if (command) {
      const toastError = (error: unknown) => {
        useAppStore.getState().pushToast(errorMessage(error), "error");
        return false;
      };
      switch (command.type) {
        case "error":
          useAppStore.getState().pushToast(command.message, "error");
          return false;
        case "join":
          return get().joinChannel(conversation.serverId, command.channel);
        case "query": {
          await get().openDirectMessage(command.nick, conversation.serverId);
          const opened = get().conversations.find(
            (entry) => entry.id === get().activeConversationId,
          );
          // Never fall through to the previous channel if the DM did not open.
          if (opened?.kind !== "dm" || ircLower(opened.nameKey || opened.name) !== ircLower(command.nick)) {
            return false;
          }
          if (!command.text) return true;
          return get().sendMessage(command.text, "privmsg");
        }
        case "action":
          if (api.isDemoMode()) return get().sendMessage(command.text, "action");
          try {
            await api.sendMessage({
              serverId: conversation.serverId,
              target: command.target,
              text: `\u0001ACTION ${command.text}\u0001`,
            });
            return true;
          } catch (error) {
            return toastError(error);
          }
        case "message":
          if (api.isDemoMode()) {
            useAppStore
              .getState()
              .pushToast(`演示模式：PRIVMSG ${command.target}，未发送到网络`);
            return true;
          }
          try {
            await api.sendMessage({
              serverId: conversation.serverId,
              target: command.target,
              text: command.text,
            });
            return true;
          } catch (error) {
            return toastError(error);
          }
        case "raw":
          if (api.isDemoMode()) {
            useAppStore.getState().pushToast(`演示模式：${command.line}，未发送到网络`);
            return true;
          }
          try {
            await api.sendRaw(conversation.serverId, command.line);
            const rawVerb = command.line.trim().split(/\s+/)[0]?.toUpperCase() ?? "";
            if (
              [
                "WHOIS",
                "WHOWAS",
                "MOTD",
                "LUSERS",
                "VERSION",
                "INFO",
                "STATS",
                "LINKS",
                "TIME",
                "ADMIN",
              ].includes(rawVerb)
            ) {
              const { useServerBufferStore } = await import("@/stores/server-buffer-store");
              void useServerBufferStore.getState().open(conversation.serverId);
            }
            return true;
          } catch (error) {
            return toastError(error);
          }
      }
    }

    if (api.isDemoMode()) {
      const outgoing: Message = {
        id: `local-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        serverId: conversation.serverId,
        conversationId: conversation.id,
        sender: "shimeng",
        senderUser: "~shimeng",
        senderHost: "staff/nexus",
        kind: kindOverride ?? "privmsg",
        content: trimmed,
        rawLine: null,
        timestamp: Date.now(),
        serverMsgid: null,
        isOwn: true,
        isHistory: true,
        translation: null,
      };
      set((state) => ({
        messagesByConversation: {
          ...state.messagesByConversation,
          [conversation.id]: [...(state.messagesByConversation[conversation.id] ?? []), outgoing],
        },
      }));
      return true;
    }

    try {
      await api.sendMessage({
        serverId: conversation.serverId,
        target: conversation.name,
        text: kindOverride === "action" ? `\u0001ACTION ${trimmed}\u0001` : trimmed,
      });
      return true;
    } catch (error) {
      useAppStore.getState().pushToast(errorMessage(error), "error");
      return false;
    }
  },

  joinChannel: async (serverId, channel) => {
    const normalized = channel.trim().startsWith("#")
      ? channel.trim()
      : `#${channel.trim().replace(/^#+/, "")}`;
    if (!/^#[\w[\]\\`^{}|.-]+$/.test(normalized)) {
      useAppStore.getState().pushToast("频道名必须以 # 开头，且不能包含空格", "error");
      return false;
    }

    const existing = get().conversations.find(
      (conversation) =>
        conversation.serverId === serverId &&
        conversation.nameKey === normalized.toLocaleLowerCase(),
    );

    if (existing && existing.isJoined) {
      await get().selectConversation(existing.id);
      return true;
    }

    if (api.isDemoMode()) {
      if (existing) {
        set((state) => ({
          conversations: state.conversations.map((item) =>
            item.id === existing.id ? { ...item, isJoined: true } : item,
          ),
        }));
        await get().selectConversation(existing.id);
        useAppStore.getState().pushToast(`演示模式：已重新加入 ${normalized}`, "success");
        return true;
      }
      const newConversation = makeConversation(serverId, normalized);
      set((state) => ({
        conversations: [...state.conversations, newConversation],
        messagesByConversation: {
          ...state.messagesByConversation,
          [newConversation.id]: [],
        },
        membersByConversation: {
          ...state.membersByConversation,
          [newConversation.id]: [],
        },
      }));
      await get().selectConversation(newConversation.id);
      useAppStore.getState().pushToast(`演示模式：已加入 ${normalized}`, "success");
      return true;
    }

    try {
      await api.joinChannel({ serverId, channel: normalized });
      if (existing) {
        await get().selectConversation(existing.id);
      }
      return true;
    } catch (error) {
      useAppStore.getState().pushToast(errorMessage(error), "error");
      return false;
    }
  },

  leaveChannel: async (conversationId) => {
    const conversation = get().conversations.find((entry) => entry.id === conversationId);
    if (!conversation || conversation.kind !== "channel" || !conversation.isJoined) return;

    if (api.isDemoMode()) {
      set((state) => ({
        conversations: state.conversations.map((item) =>
          item.id === conversationId ? { ...item, isJoined: false } : item,
        ),
      }));
      useAppStore.getState().pushToast(`演示模式：已离开 ${conversation.name}`, "success");
      return;
    }

    try {
      await api.partChannel({
        serverId: conversation.serverId,
        channel: conversation.name,
      });
    } catch (error) {
      useAppStore.getState().pushToast(errorMessage(error), "error");
    }
  },

  connectServer: async (serverId) => {
    const server = get().servers.find((entry) => entry.config.id === serverId);
    if (!server) return;

    set((state) => ({
      servers: state.servers.map((entry) =>
        entry.config.id === serverId
          ? {
              ...entry,
              status: {
                ...entry.status,
                state: "connecting",
                message: null,
                since: Date.now(),
              },
            }
          : entry,
      ),
    }));

    if (api.isDemoMode()) {
      window.setTimeout(() => {
        get().updateConnection({
          serverId,
          state: "connected",
          message: null,
          since: Date.now(),
        });
        useAppStore.getState().pushToast(`${server.config.name} 已连接（演示）`, "success");
      }, 800);
      return;
    }

    try {
      await api.connectServer(serverId);
    } catch (error) {
      get().updateConnection({
        serverId,
        state: "error",
        message: errorMessage(error),
        since: Date.now(),
      });
      useAppStore.getState().pushToast(errorMessage(error), "error");
    }
  },

  disconnectServer: async (serverId) => {
    try {
      await api.disconnectServer(serverId);
      get().updateConnection({
        serverId,
        state: "disconnected",
        message: null,
        since: Date.now(),
      });
    } catch (error) {
      useAppStore.getState().pushToast(errorMessage(error), "error");
    }
  },

  deleteServer: async (serverId) => {
    try {
      await api.deleteServer(serverId);
      set((state) => {
        const servers = state.servers.filter((entry) => entry.config.id !== serverId);
        const conversations = state.conversations.filter(
          (entry) => entry.serverId !== serverId,
        );
        const remainingIds = new Set(conversations.map((entry) => entry.id));
        const nextServerId =
          state.activeServerId === serverId
            ? (servers[0]?.config.id ?? null)
            : state.activeServerId;
        const nextConversationId =
          state.activeConversationId && remainingIds.has(state.activeConversationId)
            ? state.activeConversationId
            : (conversations.find((entry) => entry.serverId === nextServerId)?.id ??
              conversations[0]?.id ??
              null);

        return {
          servers,
          conversations,
          activeServerId: nextServerId,
          activeConversationId: nextConversationId,
        };
      });
      const { requestWorkspaceReload } = await import("@/services/settings-sync");
      requestWorkspaceReload();
      useAppStore.getState().pushToast("网络已删除", "success");
    } catch (error) {
      useAppStore.getState().pushToast(errorMessage(error), "error");
    }
  },

  retranslateMessage: async (messageId) => {
    const state = get();
    let found: Message | undefined;
    let conversationId: string | undefined;

    for (const [id, messages] of Object.entries(state.messagesByConversation)) {
      found = messages.find((message) => message.id === messageId);
      if (found) {
        conversationId = id;
        break;
      }
    }
    if (!found || !conversationId) return;

    // Fall back to the conversation's / default provider, never to
    // hard-coded demo values (DeepL, zh-CN) outside demo mode.
    const conversation = state.conversations.find((entry) => entry.id === conversationId);
    const provider =
      state.providers.find(
        (entry) => entry.id === (found.translation?.providerId ?? conversation?.providerId),
      ) ?? state.providers.find((entry) => entry.isDefault && entry.enabled);
    const pending: TranslationView = {
      status: "pending",
      content: null,
      providerId: found.translation?.providerId ?? provider?.id ?? null,
      providerName: found.translation?.providerName ?? provider?.name ?? null,
      sourceLang: found.translation?.sourceLang ?? null,
      targetLang:
        found.translation?.targetLang ??
        conversation?.targetLang ??
        useAppStore.getState().defaultTargetLang,
      error: null,
      model: found.translation?.model ?? null,
    };
    get().updateTranslation(messageId, pending);

    if (api.isDemoMode()) {
      window.setTimeout(() => {
        const current = get().messagesByConversation[conversationId]?.find(
          (message) => message.id === messageId,
        );
        if (current) get().updateTranslation(messageId, successfulTranslation(current));
      }, 900);
      return;
    }

    try {
      const translated = await api.translateMessage({
        messageId,
        providerId: pending.providerId,
        targetLang: pending.targetLang,
        force: true,
      });
      if (translated) get().updateTranslation(messageId, translated);
    } catch (error) {
      get().updateTranslation(messageId, {
        ...pending,
        status: "error",
        error: errorMessage(error),
      });
      useAppStore.getState().pushToast("重新翻译失败", "error");
    }
  },

  setDisplayMode: (conversationId, mode) => {
    const conversation = get().conversations.find((entry) => entry.id === conversationId);
    if (!conversation) return;
    set((state) => ({
      conversations: state.conversations.map((conversation) =>
        conversation.id === conversationId
          ? { ...conversation, displayMode: mode }
          : conversation,
      ),
    }));
    if (conversationId.startsWith(LOCAL_DM_PREFIX)) return;
    void api
      .setConversationTranslation({
        conversationId,
        enabled: conversation.translationEnabled,
        targetLang: conversation.targetLang,
        displayMode: mode,
        providerId: conversation.providerId,
        contextEnabled: conversation.contextEnabled,
      })
      .catch((error: unknown) => {
        useAppStore.getState().pushToast(errorMessage(error), "error");
      });
  },

  toggleFavorite: (conversationId) => {
    const conversation = get().conversations.find((entry) => entry.id === conversationId);
    if (!conversation) return;
    const favorite = !conversation.isFavorite;
    const apply = (value: boolean) =>
      set((state) => ({
        conversations: state.conversations.map((entry) =>
          entry.id === conversationId ? { ...entry, isFavorite: value } : entry,
        ),
      }));
    // Optimistic: flip now, roll back if the backend refuses.
    apply(favorite);
    if (conversationId.startsWith(LOCAL_DM_PREFIX)) return;
    void api.setFavorite(conversationId, favorite).catch((error: unknown) => {
      const current = get().conversations.find((entry) => entry.id === conversationId);
      // Only undo our own change, not a newer toggle.
      if (current?.isFavorite === favorite) apply(!favorite);
      useAppStore.getState().pushToast(errorMessage(error), "error");
    });
  },

  toggleTranslation: (conversationId) => {
    const conversation = get().conversations.find((entry) => entry.id === conversationId);
    if (!conversation) return;
    const enabled = !conversation.translationEnabled;
    set((state) => ({
      conversations: state.conversations.map((conversation) =>
        conversation.id === conversationId
          ? { ...conversation, translationEnabled: enabled }
          : conversation,
      ),
    }));
    if (conversationId.startsWith(LOCAL_DM_PREFIX)) return;
    void api
      .setConversationTranslation({
        conversationId,
        enabled,
        targetLang: conversation.targetLang,
        displayMode: conversation.displayMode,
        providerId: conversation.providerId,
        contextEnabled: conversation.contextEnabled,
      })
      .catch((error: unknown) => {
        useAppStore.getState().pushToast(errorMessage(error), "error");
      });
  },

  clearUnreadAnchor: (conversationId) => {
    set((state) => {
      const unreadAnchorByConversation = { ...state.unreadAnchorByConversation };
      const unreadJumpTargetByConversation = {
        ...state.unreadJumpTargetByConversation,
      };
      delete unreadAnchorByConversation[conversationId];
      delete unreadJumpTargetByConversation[conversationId];
      return { unreadAnchorByConversation, unreadJumpTargetByConversation };
    });
  },

  reorderConversations: async (serverId, orderedIds) => {
    const state = get();
    const scoped = state.conversations.filter(
      (conversation) => conversation.serverId === serverId,
    );
    if (scoped.length === 0) return;

    const byId = new Map(scoped.map((conversation) => [conversation.id, conversation]));
    const seen = new Set<string>();
    const normalized = orderedIds.filter((id) => {
      if (!byId.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (normalized.length === 0) return;

    const remaining = scoped
      .filter((conversation) => !seen.has(conversation.id))
      .sort((first, second) => first.sortOrder - second.sortOrder)
      .map((conversation) => conversation.id);
    const finalOrder = [...normalized, ...remaining];
    const rankById = new Map(finalOrder.map((id, index) => [id, index]));

    set((current) => ({
      conversations: current.conversations.map((conversation) => {
        const sortOrder = rankById.get(conversation.id);
        return sortOrder === undefined ? conversation : { ...conversation, sortOrder };
      }),
    }));

    try {
      await api.reorderConversations(serverId, finalOrder);
    } catch (error) {
      useAppStore.getState().pushToast(errorMessage(error), "error");
    }
  },

  updateConnection: (status) => {
    set((state) => ({
      servers: state.servers.map((server) =>
        server.config.id === status.serverId
          ? { ...server, status }
          : server,
      ),
    }));
  },

  updateServerConfig: (server) => {
    set((state) => ({
      servers: state.servers.map((entry) =>
        entry.config.id === server.id ? { ...entry, config: server } : entry,
      ),
    }));
  },

  appendMessage: (message) => {
    if (!message.conversationId) return;
    set((state) => {
      const existing = state.messagesByConversation[message.conversationId!] ?? [];
      if (idsOf(existing).has(message.id)) return state;
      if (
        message.serverMsgid &&
        !parseSegmentMsgid(message.serverMsgid) &&
        existing.some((item) => item.serverMsgid === message.serverMsgid)
      ) {
        return state;
      }

      const server = state.servers.find(
        (entry) => entry.config.id === message.serverId,
      );
      const windowFocused =
        typeof document !== "undefined" && document.hasFocus();
      const active =
        state.activeConversationId === message.conversationId && windowFocused;
      const countable =
        !message.isOwn &&
        !message.isHistory &&
        (message.kind === "privmsg" ||
          message.kind === "notice" ||
          message.kind === "action");
      const mentioned = countable && isMentioned(message.content, server?.config.nick ?? "");
      const increment = countable && !active;
      const previousAnchor = state.unreadAnchorByConversation[message.conversationId!];
      const unreadAnchorByConversation =
        increment &&
        countable &&
        (!previousAnchor || message.timestamp < previousAnchor.timestamp)
          ? {
              ...state.unreadAnchorByConversation,
              [message.conversationId!]: {
                messageId: message.id,
                timestamp: message.timestamp,
              },
            }
          : state.unreadAnchorByConversation;

      const conversations = increment
        ? state.conversations.map((entry) =>
            entry.id === message.conversationId
              ? {
                  ...entry,
                  unreadCount: entry.unreadCount + 1,
                  mentionCount: entry.mentionCount + (mentioned ? 1 : 0),
                }
              : entry,
          )
        : state.conversations;

      const servers = increment
        ? state.servers.map((entry) => {
            if (entry.config.id !== message.serverId) return entry;
            const scoped = conversations.filter(
              (conversation) => conversation.serverId === entry.config.id,
            );
            return {
              ...entry,
              unreadCount: scoped.reduce(
                (sum, conversation) => sum + conversation.unreadCount,
                0,
              ),
              mentionCount: scoped.reduce(
                (sum, conversation) => sum + conversation.mentionCount,
                0,
              ),
            };
          })
        : state.servers;

      const cap =
        state.activeConversationId === message.conversationId
          ? MAX_ACTIVE_CONVERSATION_MESSAGES
          : MAX_INACTIVE_CONVERSATION_MESSAGES;
      const updatedMessages = appendToMessages(existing, message, cap);
      const wasTrimmed =
        existing.length > 0 &&
        updatedMessages.length === cap &&
        updatedMessages[0]?.id !== existing[0]?.id;

      return {
        messagesByConversation: {
          ...state.messagesByConversation,
          [message.conversationId!]: updatedMessages,
        },
        hasMoreByConversation: wasTrimmed
          ? {
              ...state.hasMoreByConversation,
              [message.conversationId!]: true,
            }
          : state.hasMoreByConversation,
        conversations,
        servers,
        unreadAnchorByConversation,
      };
    });
    // Seen as it arrived: keep the persisted read marker current, otherwise
    // these lines would come back as unread after a restart.
    if (
      !message.isHistory &&
      get().activeConversationId === message.conversationId &&
      typeof document !== "undefined" &&
      document.hasFocus()
    ) {
      persistReadMarker(message.conversationId);
    }
  },

  updateTranslation: (messageId, translation) => {
    set((state) => {
      // Touch only the conversation that holds the message, so every other
      // list keeps its identity and does not re-render.
      for (const [conversationId, messages] of Object.entries(
        state.messagesByConversation,
      )) {
        if (!idsOf(messages).has(messageId)) continue;
        const index = messages.findIndex((message) => message.id === messageId);
        if (index < 0) return state;
        const next = messages.slice();
        next[index] = { ...messages[index]!, translation };
        messageIdIndex.set(next, idsOf(messages));
        return {
          messagesByConversation: {
            ...state.messagesByConversation,
            [conversationId]: next,
          },
        };
      }
      return state;
    });
  },

  upsertConversation: (conversation) => {
    const previous = get();
    if (
      conversation.kind === "dm" &&
      !previous.conversations.some((entry) => entry.id === conversation.id)
    ) {
      const placeholder = previous.conversations.find(
        (entry) =>
          entry.id.startsWith(LOCAL_DM_PREFIX) &&
          entry.serverId === conversation.serverId &&
          entry.nameKey === ircLower(conversation.nameKey || conversation.name),
      );
      // Carry the half-written draft and ↑ history over to the real DM
      // before the composer remounts under the new id.
      if (placeholder) {
        useComposerStore.getState().moveConversation(placeholder.id, conversation.id);
      }
    }
    set((state) => {
      const exists = state.conversations.some((entry) => entry.id === conversation.id);
      const placeholder =
        !exists && conversation.kind === "dm"
          ? state.conversations.find(
              (entry) =>
                entry.id.startsWith(LOCAL_DM_PREFIX) &&
                entry.serverId === conversation.serverId &&
                entry.nameKey === ircLower(conversation.nameKey || conversation.name),
            )
          : undefined;
      if (placeholder) {
        const moveKey = <T,>(record: Record<string, T>): Record<string, T> => {
          if (!(placeholder.id in record)) return record;
          const next = { ...record };
          const value = next[placeholder.id];
          delete next[placeholder.id];
          if (!(conversation.id in next)) next[conversation.id] = value;
          return next;
        };
        const messagesLoaded = { ...state.messagesLoaded };
        delete messagesLoaded[placeholder.id];
        return {
          conversations: state.conversations.map((entry) =>
            entry.id === placeholder.id ? conversation : entry,
          ),
          messagesByConversation: moveKey(state.messagesByConversation),
          membersByConversation: moveKey(state.membersByConversation),
          messagesLoaded,
          activeConversationId:
            state.activeConversationId === placeholder.id
              ? conversation.id
              : state.activeConversationId,
          lastConversationByServer: Object.fromEntries(
            Object.entries(state.lastConversationByServer).map(([server, id]) => [
              server,
              id === placeholder.id ? conversation.id : id,
            ]),
          ),
        };
      }
      return {
        conversations: exists
          ? state.conversations.map((entry) =>
              entry.id === conversation.id
                ? {
                    ...conversation,
                    // Counts are tracked live here; the backend's row may lag.
                    unreadCount: entry.unreadCount,
                    mentionCount: entry.mentionCount,
                  }
                : entry,
            )
          : [...state.conversations, conversation],
      };
    });
  },

  updateMembers: (conversationId, members) => {
    set((state) => ({
      membersByConversation: {
        ...state.membersByConversation,
        [conversationId]: members,
      },
    }));
  },

  applyMemberDelta: (conversationId, upserted, removed) => {
    set((state) => {
      const current = state.membersByConversation[conversationId];
      // Not loaded yet: the full list is fetched when the channel is opened.
      if (!current) return {};
      return {
        membersByConversation: {
          ...state.membersByConversation,
          [conversationId]: applyMemberDeltaToList(current, upserted, removed),
        },
      };
    });
  },

  resyncMembers: async () => {
    const ids = Object.keys(get().membersByConversation);
    await Promise.all(
      ids.map(async (conversationId) => {
        try {
          const members = await api.listMembers(conversationId);
          get().updateMembers(conversationId, members);
        } catch {
          // Keep the current list; the next delta or selection refreshes it.
        }
      }),
    );
  },

  updateProviderHealth: (health) => {
    set((state) => ({
      providerHealth: { ...state.providerHealth, [health.providerId]: health },
    }));
  },

  addServer: (server) => {
    set((state) => ({
      servers: state.servers.some((entry) => entry.config.id === server.config.id)
        ? state.servers.map((entry) =>
            entry.config.id === server.config.id ? server : entry,
          )
        : [...state.servers, server],
      activeServerId: state.activeServerId ?? server.config.id,
    }));
  },

  updateConversationSettings: (conversationId, patch) => {
    const conversation = get().conversations.find((entry) => entry.id === conversationId);
    if (!conversation) return;
    const next: Conversation = { ...conversation, ...patch };
    set((state) => ({
      conversations: state.conversations.map((entry) =>
        entry.id === conversationId ? next : entry,
      ),
    }));

    const translationChanged =
      "translationEnabled" in patch ||
      "targetLang" in patch ||
      "displayMode" in patch ||
      "providerId" in patch ||
      "contextEnabled" in patch;
    if (!translationChanged) return;

    if (conversationId.startsWith(LOCAL_DM_PREFIX)) return;
    void api
      .setConversationTranslation({
        conversationId,
        enabled: next.translationEnabled,
        targetLang: next.targetLang,
        displayMode: next.displayMode,
        providerId: next.providerId,
        contextEnabled: next.contextEnabled,
      })
      .catch((error: unknown) => {
        useAppStore.getState().pushToast(errorMessage(error), "error");
      });
  },

  upsertProvider: (provider) => {
    set((state) => {
      const exists = state.providers.some((entry) => entry.id === provider.id);
      const providers = exists
        ? state.providers.map((entry) => (entry.id === provider.id ? provider : entry))
        : [...state.providers, provider];
      const normalized = providers.map((entry) => ({
        ...entry,
        isDefault: provider.isDefault ? entry.id === provider.id : entry.isDefault,
        isFallback: provider.isFallback ? entry.id === provider.id : entry.isFallback,
      }));
      if (!normalized.some((entry) => entry.isDefault) && normalized.length > 0) {
        const preferred = Math.max(
          0,
          normalized.findIndex((entry) => entry.enabled),
        );
        normalized[preferred] = { ...normalized[preferred], isDefault: true };
      }
      return { providers: normalized };
    });
  },

  removeProvider: (providerId) => {
    set((state) => {
      const remaining = state.providers.filter((entry) => entry.id !== providerId);
      const removedDefault = state.providers.find(
        (entry) => entry.id === providerId && entry.isDefault,
      );
      const providers =
        removedDefault && remaining.length > 0
          ? remaining.map((entry, index) => ({
              ...entry,
              isDefault: index === 0,
            }))
          : remaining;
      const providerHealth = { ...state.providerHealth };
      delete providerHealth[providerId];
      return { providers, providerHealth };
    });
  },

  addProvider: (provider) => {
    set((state) => ({
      providers: [
        ...state.providers.map((entry) => ({
          ...entry,
          isDefault: provider.isDefault ? false : entry.isDefault,
          isFallback: provider.isFallback ? false : entry.isFallback,
        })),
        provider,
      ],
    }));
  },

  markActiveConversationRead: () => {
    const state = get();
    const conversationId = state.activeConversationId;
    if (!conversationId) return;
    const conversation = state.conversations.find((entry) => entry.id === conversationId);
    if (!conversation) return;
    const anchor = state.unreadAnchorByConversation[conversationId];
    if (!anchor && conversation.unreadCount === 0 && conversation.mentionCount === 0) return;

    set((current) => {
      const unreadAnchorByConversation = { ...current.unreadAnchorByConversation };
      delete unreadAnchorByConversation[conversationId];
      const unreadJumpTargetByConversation = anchor
        ? { ...current.unreadJumpTargetByConversation, [conversationId]: anchor }
        : current.unreadJumpTargetByConversation;
      return {
        unreadAnchorByConversation,
        unreadJumpTargetByConversation,
        conversations: current.conversations.map((entry) =>
          entry.id === conversationId
            ? { ...entry, unreadCount: 0, mentionCount: 0 }
            : entry,
        ),
      };
    });
    get().markServerRead(conversation.serverId);
    persistReadMarker(conversationId);
  },

  markConversationRead: (conversationId) => {
    const conversation = get().conversations.find((entry) => entry.id === conversationId);
    if (!conversation) return;
    set((state) => {
      const unreadAnchorByConversation = { ...state.unreadAnchorByConversation };
      delete unreadAnchorByConversation[conversationId];
      return {
        unreadAnchorByConversation,
        conversations: state.conversations.map((entry) =>
          entry.id === conversationId
            ? { ...entry, unreadCount: 0, mentionCount: 0 }
            : entry,
        ),
      };
    });
    get().markServerRead(conversation.serverId);
    persistReadMarker(conversationId);
  },

  markServerRead: (serverId) => {
    set((state) => {
      const conversations = state.conversations.filter(
        (conversation) => conversation.serverId === serverId,
      );
      const unread = conversations.reduce((sum, entry) => sum + entry.unreadCount, 0);
      const mentions = conversations.reduce(
        (sum, entry) => sum + entry.mentionCount,
        0,
      );
      return {
        servers: state.servers.map((server) =>
          server.config.id === serverId
            ? {
                ...server,
                unreadCount: unread,
                mentionCount: mentions,
              }
            : server,
        ),
      };
    });
  },
}));

export function conversationsForServer(
  conversations: Conversation[],
  serverId: string | null,
): Conversation[] {
  if (!serverId) return [];
  return conversations
    .filter((conversation) => conversation.serverId === serverId)
    .sort((first, second) => first.sortOrder - second.sortOrder);
}

export function serverInitials(name: string): string {
  const parts = name.split(/[.\s-]+/).filter(Boolean);
  if (parts.length > 1) return unique(parts.map((part) => part[0])).join("").slice(0, 2);
  return name.slice(0, 2);
}
