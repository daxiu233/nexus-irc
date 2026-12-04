import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/services/api";
import { useAppStore } from "@/stores/app-store";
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

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  translateDraft: vi.fn(),
}));

const sendMessage = vi.fn().mockResolvedValue(true);

beforeEach(() => {
  sendMessage.mockClear();
  useChatStore.setState({ sendMessage, conversations: [conversation], providers: [] });
  useComposerStore.setState({ drafts: {}, aliases: {}, history: { c1: ["previous message"] } });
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

  it("follows a draft carried over from a temporary DM", () => {
    const local = { ...conversation, id: "local-dm:s1:bob", kind: "dm" as const, name: "bob" };
    const real = { ...local, id: "dm-bob" };
    const { rerender } = render(<Composer key={local.id} conversation={local} />);
    const input = () => screen.getByLabelText("发送消息到 bob") as HTMLTextAreaElement;
    fireEvent.change(input(), { target: { value: "unsent words" } });

    act(() => useComposerStore.getState().moveConversation(local.id, real.id));
    rerender(<Composer key={real.id} conversation={real} />);
    expect(input().value).toBe("unsent words");

    act(() => useComposerStore.getState().setDraft(local.id, ""));
    expect(input().value).toBe("");
  });

  it("keeps the draft per conversation across remounts", () => {
    const { unmount } = render(<Composer conversation={conversation} />);
    fireEvent.change(textbox(), { target: { value: "half-written" } });
    unmount();
    render(<Composer conversation={conversation} />);
    expect(textbox().value).toBe("half-written");
  });
});

describe("Composer translation preview", () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  const result = (text: string) => ({
    text,
    detectedSourceLang: "zh",
    providerId: "p",
    providerName: "Test",
    model: null,
    latencyMs: 1,
  });

  it("drops a stale preview result that arrives after a newer request", async () => {
    const first = deferred<ReturnType<typeof result>>();
    const second = deferred<ReturnType<typeof result>>();
    const translate = vi.mocked(api.translateDraft);
    translate.mockReset();
    translate
      .mockReturnValueOnce(first.promise as never)
      .mockReturnValueOnce(second.promise as never);

    render(<Composer conversation={conversation} />);
    const input = textbox();
    fireEvent.change(input, { target: { value: "你好 hello" } });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    // Switching the send language closes the preview; Enter asks again.
    fireEvent.change(screen.getByLabelText("发送语言"), { target: { value: "ja" } });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    expect(translate).toHaveBeenCalledTimes(2);

    await act(async () => {
      second.resolve(result("second"));
      await second.promise;
    });
    await act(async () => {
      first.resolve(result("first"));
      await first.promise;
    });

    const translated = screen.getByLabelText("可编辑的译文") as HTMLTextAreaElement;
    expect(translated.value).toBe("second");
  });

  it("honours the Enter-to-send setting while the preview is open", async () => {
    const translate = vi.mocked(api.translateDraft);
    translate.mockReset();
    translate.mockResolvedValue(result("hello") as never);
    useAppStore.setState({ sendOnEnter: false });
    try {
      render(<Composer conversation={conversation} />);
      const input = textbox();
      fireEvent.change(input, { target: { value: "你好" } });
      await act(async () => {
        fireEvent.keyDown(input, { key: "Enter", keyCode: 13, metaKey: true });
      });
      expect(screen.getByLabelText("可编辑的译文")).toBeInTheDocument();

      fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
      fireEvent.keyDown(screen.getByLabelText("可编辑的译文"), { key: "Enter", keyCode: 13 });
      expect(sendMessage).not.toHaveBeenCalled();

      await act(async () => {
        fireEvent.keyDown(input, { key: "Enter", keyCode: 13, metaKey: true });
      });
      expect(sendMessage).toHaveBeenCalledWith("hello");
    } finally {
      useAppStore.setState({ sendOnEnter: true });
    }
  });
});

describe("Composer Tab handling", () => {
  beforeEach(() => {
    useChatStore.setState({
      membersByConversation: {
        c1: [{ nick: "alice", prefix: "", account: null, away: false } as never],
      },
    });
  });

  function tab(input: HTMLTextAreaElement, init: Record<string, unknown> = {}) {
    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
      ...init,
    });
    input.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it("lets Tab move focus out when there is nothing to complete", () => {
    render(<Composer conversation={conversation} />);
    const input = textbox();
    input.focus();
    expect(tab(input)).toBe(false);
    fireEvent.change(input, { target: { value: "hello " } });
    expect(tab(input)).toBe(false);
  });

  it("never intercepts Shift+Tab", () => {
    render(<Composer conversation={conversation} />);
    const input = textbox();
    fireEvent.change(input, { target: { value: "ali" } });
    input.setSelectionRange(3, 3);
    expect(tab(input, { shiftKey: true })).toBe(false);
    expect(input.value).toBe("ali");
  });

  it("completes a nickname and keeps focus when a match exists", () => {
    render(<Composer conversation={conversation} />);
    const input = textbox();
    fireEvent.change(input, { target: { value: "ali" } });
    input.setSelectionRange(3, 3);
    let prevented = false;
    act(() => {
      prevented = tab(input);
    });
    expect(prevented).toBe(true);
    expect(input.value).toBe("alice");
  });
});
