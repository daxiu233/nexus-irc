import { describe, expect, it } from "vitest";
import { buildMessageItems, messageMatchesQuery } from "@/lib/message-grouping";
import type { Message } from "@/types/ipc";

const base = new Date().setHours(10, 0, 0, 0);

function message({
  id,
  content,
  ...input
}: Partial<Message> & Pick<Message, "id" | "content">): Message {
  return {
    id,
    serverId: "libera",
    conversationId: "libera-rust",
    sender: "alice",
    senderUser: null,
    senderHost: null,
    kind: "privmsg",
    content,
    rawLine: null,
    timestamp: base,
    serverMsgid: null,
    isOwn: false,
    isHistory: true,
    translation: null,
    ...input,
  };
}

describe("buildMessageItems", () => {
  it("inserts date separators and groups adjacent messages from one sender", () => {
    const items = buildMessageItems([
      message({ id: "1", content: "first", timestamp: base }),
      message({ id: "2", content: "second", timestamp: base + 60_000 }),
      message({
        id: "3",
        content: "next day",
        timestamp: base + 24 * 60 * 60_000,
      }),
    ]);

    expect(items[0]).toMatchObject({ type: "date", label: "今天" });
    expect(items[1]).toMatchObject({ type: "message", grouped: false });
    expect(items[2]).toMatchObject({ type: "message", grouped: true });
    expect(items[3]).toMatchObject({ type: "date" });
    expect(items[4]).toMatchObject({ type: "message", grouped: false });
  });

  it("collapses consecutive system messages into a single expandable group", () => {
    const items = buildMessageItems([
      message({
        id: "join-1",
        content: "alice 加入了频道",
        kind: "join",
        timestamp: base,
      }),
      message({
        id: "part-1",
        content: "bob 离开了频道",
        sender: "bob",
        kind: "part",
        timestamp: base + 1000,
      }),
      message({ id: "chat-1", content: "hello", timestamp: base + 2000 }),
    ]);

    const system = items.find((item) => item.type === "system");
    expect(system).toBeDefined();
    if (system?.type === "system") {
      expect(system.messages).toHaveLength(2);
    }
    expect(items.at(-1)).toMatchObject({ type: "message", grouped: false });
  });

  it("matches original and translated text for channel search", () => {
    const entry = message({
      id: "search-1",
      content: "The queue is backed up",
      translation: {
        status: "success",
        content: "队列已经积压",
        providerId: "provider-deepl",
        providerName: "DeepL",
        sourceLang: "EN",
        targetLang: "zh-CN",
        error: null,
        model: null,
      },
    });

    expect(messageMatchesQuery(entry, "queue")).toBe(true);
    expect(messageMatchesQuery(entry, "积压")).toBe(true);
    expect(messageMatchesQuery(entry, "missing")).toBe(false);
  });
});
