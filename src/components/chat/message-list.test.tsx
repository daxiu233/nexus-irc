import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessageList } from "@/components/chat/message-list";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useChatStore } from "@/stores/chat-store";
import type { Conversation, Message } from "@/types/ipc";

const conversation: Conversation = {
  id: "c1",
  serverId: "s1",
  kind: "channel",
  name: "#rust",
  nameKey: "#rust",
  topic: null,
  isJoined: true,
  isFavorite: false,
  sortOrder: 0,
  unreadCount: 0,
  mentionCount: 0,
  translationEnabled: false,
  targetLang: null,
  displayMode: "original",
  providerId: null,
  contextEnabled: false,
};

function message(id: string, timestamp: number): Message {
  return {
    id,
    serverId: "s1",
    conversationId: "c1",
    sender: "alice",
    senderUser: null,
    senderHost: null,
    kind: "privmsg",
    content: `text ${id}`,
    rawLine: null,
    timestamp,
    serverMsgid: null,
    isOwn: false,
    isHistory: false,
    translation: null,
  };
}

const base = new Date(2026, 0, 1, 10, 0).getTime();
const messages = [message("m1", base), message("m2", base + 1_000), message("m3", base + 2_000)];

let height: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
});
afterEach(() => height.mockRestore());

function renderList(searchQuery = "") {
  return render(
    <TooltipProvider>
      <MessageList
        conversation={conversation}
        messages={messages}
        ownNick="nexus"
        searchQuery={searchQuery}
        showSystemMessages
        onQuote={vi.fn()}
      />
    </TooltipProvider>,
  );
}

describe("MessageList unread divider", () => {
  it("draws a 'new messages' line before the first unread message", () => {
    useChatStore.setState({
      unreadAnchorByConversation: {},
      unreadJumpTargetByConversation: { c1: { messageId: "m2", timestamp: base + 1_000 } },
    });
    renderList();
    const divider = screen.getByRole("separator", { name: "以下为新消息" });
    const unread = screen.getByText("text m2");
    expect(
      divider.compareDocumentPosition(unread) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByText("text m1").compareDocumentPosition(divider) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps the divider after the unread anchor is cleared", () => {
    useChatStore.setState({
      unreadAnchorByConversation: {},
      unreadJumpTargetByConversation: { c1: { messageId: "m3", timestamp: base + 2_000 } },
    });
    renderList();
    act(() => useChatStore.getState().clearUnreadAnchor("c1"));
    expect(screen.getByRole("separator", { name: "以下为新消息" })).toBeInTheDocument();
  });

  it("draws no divider without unread messages", () => {
    useChatStore.setState({ unreadAnchorByConversation: {}, unreadJumpTargetByConversation: {} });
    renderList();
    expect(screen.queryByRole("separator", { name: "以下为新消息" })).toBeNull();
  });
});
