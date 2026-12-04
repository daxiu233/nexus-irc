import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MessageItem } from "@/components/chat/message-item";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useChatStore } from "@/stores/chat-store";
import type { Conversation, Message, TranslationView } from "@/types/ipc";

const conversation: Conversation = {
  id: "libera-rust",
  serverId: "libera",
  kind: "channel",
  name: "#rust",
  nameKey: "#rust",
  topic: "Rust community",
  isJoined: true,
  isFavorite: true,
  sortOrder: 0,
  unreadCount: 0,
  mentionCount: 0,
  translationEnabled: true,
  targetLang: "zh-CN",
  displayMode: "bilingual",
  providerId: "provider-deepl",
  contextEnabled: true,
};

function message(translation: TranslationView | null): Message {
  return {
    id: "msg-1",
    serverId: "libera",
    conversationId: "libera-rust",
    sender: "alice",
    senderUser: "~alice",
    senderHost: "staff/nexus",
    kind: "privmsg",
    content: "Does anyone know how to configure SASL?",
    rawLine: null,
    timestamp: Date.now(),
    serverMsgid: null,
    isOwn: false,
    isHistory: true,
    translation,
  };
}

function renderMessage(translation: TranslationView | null) {
  return render(
    <TooltipProvider>
      <MessageItem
        message={message(translation)}
        conversation={conversation}
        grouped={false}
        ownNick="shimeng"
        onQuote={vi.fn()}
      />
    </TooltipProvider>,
  );
}

describe("MessageItem", () => {
  it("renders original and successful translation together in bilingual mode", () => {
    renderMessage({
      status: "success",
      content: "有人知道如何配置 SASL 吗？",
      providerId: "provider-deepl",
      providerName: "DeepL",
      sourceLang: "EN",
      targetLang: "zh-CN",
      error: null,
      model: "deepl-v3",
    });

    expect(
      screen.getByText("Does anyone know how to configure SASL?"),
    ).toBeInTheDocument();
    expect(screen.getByText("有人知道如何配置 SASL 吗？")).toBeInTheDocument();
    expect(screen.getByText("DeepL")).toBeInTheDocument();
  });

  it("shows a lightweight error state and retries the translation", () => {
    const retranslate = vi
      .spyOn(useChatStore.getState(), "retranslateMessage")
      .mockResolvedValue(undefined);

    renderMessage({
      status: "error",
      content: null,
      providerId: "provider-deepl",
      providerName: "DeepL",
      sourceLang: "EN",
      targetLang: "zh-CN",
      error: "请求超时",
      model: "deepl-v3",
    });

    expect(screen.getByText(/翻译失败/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(retranslate).toHaveBeenCalledWith("msg-1");

    retranslate.mockRestore();
  });

  it("exposes the hover-mode translation to screen readers", () => {
    render(
      <TooltipProvider>
        <MessageItem
          message={message({
            status: "success",
            content: "你好",
            providerId: null,
            providerName: null,
            sourceLang: "en",
            targetLang: "zh-CN",
            error: null,
            model: null,
          })}
          conversation={{ ...conversation, displayMode: "hover" }}
          grouped={false}
          ownNick="shimeng"
          onQuote={vi.fn()}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("译文：你好")).toHaveClass("sr-only");
  });
});
