import { beforeEach, describe, expect, it, vi } from "vitest";
import { LOCAL_DM_PREFIX, useChatStore } from "@/stores/chat-store";
import type { Conversation, Message } from "@/types/ipc";

function makeConversation(id: string, sortOrder: number): Conversation {
  return {
    id,
    serverId: "server-1",
    kind: "channel",
    name: `#${id}`,
    nameKey: `#${id}`,
    topic: null,
    isJoined: true,
    isFavorite: false,
    sortOrder,
    unreadCount: 0,
    mentionCount: 0,
    translationEnabled: false,
    targetLang: null,
    displayMode: "original",
    providerId: null,
    contextEnabled: false,
  };
}

function makeMessage(id: string, conversationId: string, timestamp: number): Message {
  return {
    id,
    serverId: "server-1",
    conversationId,
    sender: "alice",
    senderUser: "~alice",
    senderHost: "example",
    kind: "privmsg",
    content: `message ${id}`,
    rawLine: null,
    timestamp,
    serverMsgid: null,
    isOwn: false,
    isHistory: false,
    translation: null,
  };
}

beforeEach(() => {
  useChatStore.setState({
    servers: [],
    conversations: [],
    messagesByConversation: {},
    messagesLoaded: {},
    membersByConversation: {},
    hasMoreByConversation: {},
    activeServerId: "server-1",
    activeConversationId: "active",
    lastConversationByServer: {},
    unreadAnchorByConversation: {},
    unreadJumpTargetByConversation: {},
    loading: false,
    initializing: false,
    initialized: true,
    loadingByConversation: {},
    errorByConversation: {},
    loadingOlderByConversation: {},
    error: null,
  });
});

describe("chat store unread anchors", () => {
  it("keeps the first unread message and hands it off when selected", async () => {
    useChatStore.setState({ conversations: [makeConversation("target", 0)] });

    useChatStore.getState().appendMessage(makeMessage("first", "target", 1_000));
    useChatStore.getState().appendMessage(makeMessage("second", "target", 2_000));

    expect(useChatStore.getState().unreadAnchorByConversation.target).toEqual({
      messageId: "first",
      timestamp: 1_000,
    });

    await useChatStore.getState().selectConversation("target");

    expect(useChatStore.getState().unreadAnchorByConversation.target).toBeUndefined();
    expect(useChatStore.getState().unreadJumpTargetByConversation.target).toEqual({
      messageId: "first",
      timestamp: 1_000,
    });
  });
});

describe("chat store conversation ordering", () => {
  it("normalizes a partial order and updates sortOrder for the server", async () => {
    useChatStore.setState({
      conversations: [
        makeConversation("first", 0),
        makeConversation("second", 1),
        makeConversation("third", 2),
      ],
    });

    await useChatStore
      .getState()
      .reorderConversations("server-1", ["third", "first"]);

    const ordered = [...useChatStore.getState().conversations]
      .sort((first, second) => first.sortOrder - second.sortOrder)
      .map((conversation) => conversation.id);
    expect(ordered).toEqual(["third", "first", "second"]);
  });
});

describe("chat store direct messages", () => {
  it("opens a local DM and swaps it for the backend conversation", async () => {
    useChatStore.setState({ conversations: [makeConversation("active", 0)] });

    await useChatStore.getState().openDirectMessage("Bob[away]");
    const state = useChatStore.getState();
    const local = state.conversations.find((entry) => entry.kind === "dm");
    expect(local?.id.startsWith(LOCAL_DM_PREFIX)).toBe(true);
    expect(state.activeConversationId).toBe(local?.id);

    // Opening again reuses the same conversation (RFC 1459 case folding).
    await useChatStore.getState().openDirectMessage("bob{AWAY}");
    expect(
      useChatStore.getState().conversations.filter((entry) => entry.kind === "dm"),
    ).toHaveLength(1);

    useChatStore.getState().upsertConversation({
      ...makeConversation("real-dm", 5),
      kind: "dm",
      name: "Bob[away]",
      nameKey: "bob{away}",
    });
    const after = useChatStore.getState();
    expect(after.conversations.filter((entry) => entry.kind === "dm").map((entry) => entry.id))
      .toEqual(["real-dm"]);
    expect(after.activeConversationId).toBe("real-dm");
  });
});

describe("chat store focus read", () => {
  it("clears the active conversation's unread state when focus returns", () => {
    useChatStore.setState({ conversations: [makeConversation("active", 0)] });
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    useChatStore.getState().appendMessage(makeMessage("m1", "active", 1_000));
    expect(useChatStore.getState().conversations[0].unreadCount).toBe(1);

    hasFocus.mockReturnValue(true);
    useChatStore.getState().markActiveConversationRead();
    const state = useChatStore.getState();
    expect(state.conversations[0].unreadCount).toBe(0);
    expect(state.unreadAnchorByConversation.active).toBeUndefined();
    expect(state.unreadJumpTargetByConversation.active?.messageId).toBe("m1");
    hasFocus.mockRestore();
  });
});

describe("chat store persisted read state and favorites", () => {
  it("marks a conversation read without switching to it and persists the marker", async () => {
    vi.useFakeTimers();
    const api = await import("@/services/api");
    const markRead = vi.spyOn(api, "markRead").mockResolvedValue();
    useChatStore.setState({
      conversations: [
        makeConversation("active", 0),
        { ...makeConversation("other", 1), unreadCount: 3, mentionCount: 1 },
      ],
      unreadAnchorByConversation: { other: { messageId: "m1", timestamp: 1 } },
    });

    useChatStore.getState().markConversationRead("other");

    const state = useChatStore.getState();
    expect(state.activeConversationId).toBe("active");
    const other = state.conversations.find((entry) => entry.id === "other");
    expect(other?.unreadCount).toBe(0);
    expect(other?.mentionCount).toBe(0);
    expect(state.unreadAnchorByConversation.other).toBeUndefined();

    expect(markRead).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(markRead).toHaveBeenCalledWith("other");

    markRead.mockRestore();
    vi.useRealTimers();
  });

  it("toggles a favorite optimistically and rolls back when saving fails", async () => {
    const api = await import("@/services/api");
    let reject: (error: unknown) => void = () => {};
    const setFavorite = vi
      .spyOn(api, "setFavorite")
      .mockReturnValue(new Promise<void>((_, fail) => (reject = fail)));
    useChatStore.setState({ conversations: [makeConversation("active", 0)] });

    useChatStore.getState().toggleFavorite("active");
    expect(useChatStore.getState().conversations[0].isFavorite).toBe(true);
    expect(setFavorite).toHaveBeenCalledWith("active", true);

    reject(new Error("disk full"));
    await vi.waitFor(() =>
      expect(useChatStore.getState().conversations[0].isFavorite).toBe(false),
    );
    setFavorite.mockRestore();
  });

  it("keeps live unread counts when the backend re-sends a conversation", () => {
    useChatStore.setState({
      conversations: [{ ...makeConversation("other", 0), unreadCount: 4 }],
    });
    useChatStore
      .getState()
      .upsertConversation({ ...makeConversation("other", 0), topic: "new topic" });
    const other = useChatStore.getState().conversations[0];
    expect(other.topic).toBe("new topic");
    expect(other.unreadCount).toBe(4);
  });
});
