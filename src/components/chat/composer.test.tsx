import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Composer } from "@/components/chat/composer";
import { useChatStore } from "@/stores/chat-store";
import { useComposerStore } from "@/stores/composer-store";
import type { Conversation } from "@/types/ipc";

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
  targetLang: "zh-CN",
  displayMode: "original",
  providerId: null,
  contextEnabled: false,
};

const sendMessage = vi.fn().mockResolvedValue(true);

beforeEach(() => {
  sendMessage.mockClear();
  useChatStore.setState({ sendMessage, conversations: [conversation], providers: [] });
  useComposerStore.setState({ drafts: {}, history: { c1: ["previous message"] } });
});

function textbox() {
  return screen.getByLabelText("发送消息到 #rust") as HTMLTextAreaElement;
}

describe("Composer IME handling", () => {
  it("does not send on Enter while an IME is composing", () => {
    render(<Composer conversation={conversation} />);
    const input = textbox();
    fireEvent.change(input, { target: { value: "nihao" } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    fireEvent.compositionEnd(input);
    // Safari fires the committing Enter after compositionend with keyCode 229.
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(sendMessage).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    expect(sendMessage).toHaveBeenCalledWith("nihao");
  });

  it("leaves arrow keys and Escape to the IME while composing", () => {
    render(<Composer conversation={conversation} />);
    const input = textbox();
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "ArrowUp", keyCode: 229 });
    expect(input.value).toBe("");
    fireEvent.compositionEnd(input);

    fireEvent.keyDown(input, { key: "ArrowUp", keyCode: 38 });
    expect(input.value).toBe("previous message");
  });

  it("keeps the draft per conversation across remounts", () => {
    const { unmount } = render(<Composer conversation={conversation} />);
    fireEvent.change(textbox(), { target: { value: "half-written" } });
    unmount();
    render(<Composer conversation={conversation} />);
    expect(textbox().value).toBe("half-written");
  });
});
