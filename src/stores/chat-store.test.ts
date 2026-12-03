import { beforeEach, describe, expect, it } from "vitest";
import { useChatStore } from "@/stores/chat-store";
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
    messagesLoading: false,
    loadingOlder: false,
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
