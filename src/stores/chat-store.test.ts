import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "@/stores/app-store";
import {
  LOCAL_DM_PREFIX,
  MAX_INACTIVE_CONVERSATION_MESSAGES,
  useChatStore,
} from "@/stores/chat-store";
import { useComposerStore } from "@/stores/composer-store";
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

  it("carries the draft and send history over to the real DM", async () => {
    useComposerStore.setState({ drafts: {}, history: {}, aliases: {} });
    useChatStore.setState({ conversations: [makeConversation("active", 0)] });
    await useChatStore.getState().openDirectMessage("carol");
    const localId = useChatStore.getState().activeConversationId!;
    useComposerStore.getState().pushHistory(localId, "hi carol");
    useComposerStore.getState().setDraft(localId, "are you around?");

    useChatStore.getState().upsertConversation({
      ...makeConversation("real-carol", 5),
      kind: "dm",
      name: "carol",
      nameKey: "carol",
    });
    const composer = useComposerStore.getState();
    expect(composer.drafts["real-carol"]).toBe("are you around?");
    expect(composer.drafts[localId]).toBeUndefined();
    expect(composer.history["real-carol"]).toEqual(["hi carol"]);

    // A send that started in the temporary DM and finishes after the swap
    // clears the draft of the conversation that replaced it.
    useComposerStore.getState().setDraft(localId, "");
    expect(useComposerStore.getState().drafts["real-carol"]).toBeUndefined();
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

describe("chat store message performance paths", () => {
  it("dedupes appended messages and merges segments only at the tail", () => {
    useChatStore.setState({ conversations: [makeConversation("target", 0)] });
    const append = useChatStore.getState().appendMessage;
    append(makeMessage("m1", "target", 1));
    append(makeMessage("m1", "target", 1));
    append({ ...makeMessage("s1", "target", 2), content: "hel", serverMsgid: "nexus-seg:x:0:2" });
    append({ ...makeMessage("s2", "target", 3), content: "lo", serverMsgid: "nexus-seg:x:1:2" });
    append(makeMessage("m2", "target", 4));
    const messages = useChatStore.getState().messagesByConversation.target;
    expect(messages.map((message) => message.id)).toEqual(["m1", "s1", "m2"]);
    expect(messages[1]!.content).toBe("hello");
    // A segment absorbed into the merged line is still recognised as a duplicate.
    append({ ...makeMessage("s2", "target", 3), content: "lo", serverMsgid: "nexus-seg:x:1:2" });
    expect(useChatStore.getState().messagesByConversation.target).toHaveLength(3);
  });

  it("updates a translation without touching other conversations", () => {
    const other = [makeMessage("o1", "other", 1)];
    useChatStore.setState({
      messagesByConversation: { other, target: [makeMessage("t1", "target", 1)] },
    });
    useChatStore.getState().updateTranslation("t1", {
      status: "success",
      content: "你好",
      providerId: null,
      providerName: null,
      sourceLang: "en",
      targetLang: "zh-CN",
      error: null,
      model: null,
    });
    const state = useChatStore.getState().messagesByConversation;
    expect(state.other).toBe(other);
    expect(state.target[0]!.translation?.content).toBe("你好");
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

  it("caps inactive conversation messages in memory and marks hasMore", () => {
    const seeded = Array.from(
      { length: MAX_INACTIVE_CONVERSATION_MESSAGES },
      (_, index) => makeMessage(`m-${index}`, "other", index + 1),
    );
    useChatStore.setState({
      activeConversationId: "active",
      conversations: [makeConversation("active", 0), makeConversation("other", 1)],
      messagesByConversation: { other: seeded },
      hasMoreByConversation: { other: false },
    });

    useChatStore
      .getState()
      .appendMessage(
        makeMessage(
          `m-${MAX_INACTIVE_CONVERSATION_MESSAGES}`,
          "other",
          MAX_INACTIVE_CONVERSATION_MESSAGES + 1,
        ),
      );

    const state = useChatStore.getState();
    expect(state.messagesByConversation.other).toHaveLength(
      MAX_INACTIVE_CONVERSATION_MESSAGES,
    );
    expect(state.messagesByConversation.other[0].id).toBe("m-1");
    expect(state.hasMoreByConversation.other).toBe(true);
  });

  it("defaults auto-translation off and syncs allowCloudTranslation", async () => {
    const api = await import("@/services/api");
    const setPreference = vi.spyOn(api, "setPreference").mockResolvedValue();

    expect(useAppStore.getState().defaultTranslationEnabled).toBe(false);
    useAppStore.getState().setAllowCloudTranslation(false);
    expect(useAppStore.getState().allowCloudTranslation).toBe(false);
    expect(setPreference).toHaveBeenCalledWith("allowCloudTranslation", false);

    setPreference.mockRestore();
  });
});
